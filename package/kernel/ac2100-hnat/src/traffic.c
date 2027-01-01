// SPDX-License-Identifier: GPL-2.0-only
/* Per-client accounting for the MT7621 frame engine and wrtbwmon. */
#include <linux/debugfs.h>
#include <linux/etherdevice.h>
#include <linux/ip.h>
#include <linux/ipv6.h>
#include <linux/module.h>
#include <linux/netfilter_bridge.h>
#include <linux/seq_file.h>
#include "nf_hnat_mtk.h"
#include "hnat.h"
#include "ac2100.h"
#include "traffic.h"

#define AG_BASE 0x2000
#define AG_STRIDE 0x10

bool ac2100_collect;
static DEFINE_MUTEX(control_lock);
static DEFINE_SPINLOCK(bw_lock);
static struct bw_table table;
static struct bw_meter meters[BW_LAST_GROUP + 1];
static void __iomem *ag_base;
static char lan[IFNAMSIZ];
static u64 session;

/* MT7621 accounting groups are in the FE, not the MT798x per-FOE MIB.
 * Read low, high and packet words in the same order as PpeGetAGCnt(). */
static u64 read_group(unsigned int group)
{
	void __iomem *reg = ag_base + group * AG_STRIDE;
	u64 bytes = readl(reg);

	bytes |= (u64)readl(reg + 4) << 32;
	readl(reg + 8);
	return bytes;
}

static u64 sample(unsigned int group)
{
	u64 a = read_group(group);
	u64 b = read_group(group);

	/* Low word may have wrapped between the two reads making up b. */
	if (!meters[group].clear_on_read && b > a && b - a >= BIT_ULL(32))
		b = read_group(group);
	return bw_delta(&meters[group], a, b);
}

static void collect_hardware(u64 now)
{
	unsigned int i;

	lockdep_assert_held(&bw_lock);
	if (!ag_base || !ac2100_collect)
		return;
	for (i = 1; i <= BW_LAST_GROUP; i++)
		if (i <= 2 * table.pairs || i > 2 * BW_PAIRS)
			bw_hardware(&table, i, sample(i), now);
}

static void baseline(void)
{
	unsigned int i;

	memset(meters, 0, sizeof(meters));
	if (ag_base && ac2100_collect)
		for (i = 1; i <= BW_LAST_GROUP; i++)
			sample(i);
}

void ac2100_count_start(void __iomem *base)
{
	spin_lock_bh(&bw_lock);
	ag_base = base + AG_BASE;
	baseline();
	spin_unlock_bh(&bw_lock);
}

void ac2100_count_stop(void)
{
	spin_lock_bh(&bw_lock);
	collect_hardware(ktime_get_boottime_seconds());
	ag_base = NULL;
	bw_unmap(&table);
	spin_unlock_bh(&bw_lock);
}

/* Only count packets crossing the selected LAN boundary. For a wireless
 * bridge, the registered AP client is the uplink. Ignore local switching. */
enum bw_dir ac2100_count_forward(struct sk_buff *skb, const struct nf_hook_state *state)
{
	struct net_device *in = state->in, *out = state->out;
	const struct net_device *master = NULL;
	struct bw_key key = {};
	struct bw_host *host;
	enum bw_dir dir = BW_NONE;
	bool up, down;
	u8 family = state->pf;
	int offset = skb_network_offset(skb);
	unsigned int i;

	if (!in || !out || offset < 0 || offset >= skb->len)
		return BW_NONE;
	if (family == NFPROTO_BRIDGE) {
		master = netdev_master_upper_dev_get_rcu(in);
		if (!master || master != netdev_master_upper_dev_get_rcu(out))
			return BW_NONE;
		up = ac2100_is_apcli(get_index_from_dev(out));
		down = ac2100_is_apcli(get_index_from_dev(in));
		if (skb->protocol == htons(ETH_P_IP))
			family = NFPROTO_IPV4;
		else if (skb->protocol == htons(ETH_P_IPV6))
			family = NFPROTO_IPV6;
		else
			return BW_NONE;
	}
	spin_lock_bh(&bw_lock);
	if (!ac2100_collect)
		goto done;
	if (master) {
		if (strcmp(master->name, lan))
			goto done;
	} else {
		up = !strcmp(in->name, lan);
		down = !strcmp(out->name, lan);
	}
	if (up == down)
		goto done;
	if (family == NFPROTO_IPV4) {
		struct iphdr buf;
		const struct iphdr *ip = skb_header_pointer(skb, offset, sizeof(buf), &buf);

		if (!ip || ip->version != 4 || ipv4_is_multicast(ip->daddr))
			goto done;
		key.family = AF_INET;
		key.ip[0] = ntohl(up ? ip->saddr : ip->daddr);
	} else if (family == NFPROTO_IPV6) {
		struct ipv6hdr buf;
		const struct ipv6hdr *ip = skb_header_pointer(skb, offset, sizeof(buf), &buf);
		const struct in6_addr *addr;

		if (!ip || ip->version != 6 || ip->daddr.s6_addr[0] == 0xff)
			goto done;
		key.family = AF_INET6;
		addr = up ? &ip->saddr : &ip->daddr;
		for (i = 0; i < 4; i++)
			key.ip[i] = ntohl(addr->s6_addr32[i]);
	} else {
		goto done;
	}
	dir = up ? BW_UP : BW_DOWN;
	host = bw_find(&table, &key);
	bw_add(host, &host->cpu[dir - 1], skb->len - offset, ktime_get_boottime_seconds());
done:
	spin_unlock_bh(&bw_lock);
	return dir;
}

void ac2100_count_bind(struct foe_entry *e, enum bw_dir dir)
{
	lockdep_assert_held(&ac2100_foe_lock);
	spin_lock(&bw_lock);
	if (ag_base && ac2100_collect)
		bw_assign(&table, e, dir);
	spin_unlock(&bw_lock);
}

static int traffic_show(struct seq_file *seq, void *unused)
{
	struct bw_table *copy;
	char name[IFNAMSIZ];
	bool enabled, active;
	u64 stamp, epoch;
	unsigned int i, j;

	copy = kvmalloc(sizeof(*copy), GFP_KERNEL);
	if (!copy)
		return -ENOMEM;
	spin_lock_bh(&bw_lock);
	stamp = ktime_to_ms(ktime_get_boottime());
	collect_hardware(div_u64(stamp, 1000));
	memcpy(copy, &table, sizeof(*copy));
	strscpy(name, lan, sizeof(name));
	active = ag_base != NULL;
	enabled = ac2100_collect;
	epoch = session;
	spin_unlock_bh(&bw_lock);

	seq_printf(seq, "v1 %u %u %s %llu %llu %u %u\n", enabled, active,
		   enabled ? name : "-", epoch, stamp, copy->pairs, BW_PAIRS);
	for (i = 0; i <= BW_HOSTS; i++) {
		struct bw_host *h = &copy->hosts[i];
		__be32 ip[4];

		if (!h->first && !h->group)
			continue;
		for (j = 0; j < 4; j++)
			ip[j] = htonl(h->key.ip[j]);
		if (i == BW_OTHER)
			seq_puts(seq, "other");
		else if (h->key.family == AF_INET)
			seq_printf(seq, "%pI4", ip);
		else
			seq_printf(seq, "%pI6c", ip);
		seq_printf(seq, " %llu %llu %llu %llu %llu %llu %u\n",
			   h->cpu[0], h->cpu[1], h->ppe[0], h->ppe[1],
			   h->first, h->last, h->group);
	}
	kvfree(copy);
	return 0;
}

static int traffic_open(struct inode *inode, struct file *file)
{
	return single_open(file, traffic_show, NULL);
}

/* A control change never enables HNAT. Drain old mappings before reusing
 * any group. Do not take the FOE lock while holding bw_lock. */
static ssize_t traffic_write(struct file *file, const char __user *buf, size_t len,
			     loff_t *pos)
{
	char command[32], *name;
	u64 expected = 0;
	bool reset, stop;
	ssize_t ret = len;

	if (!len || len >= sizeof(command))
		return -EINVAL;
	if (copy_from_user(command, buf, len))
		return -EFAULT;
	command[len] = 0;
	name = strim(command);
	reset = !strncmp(name, "reset ", 6);
	if (reset && kstrtou64(name + 6, 10, &expected))
		return -EINVAL;
	stop = !strcmp(name, "stop");
	if (!reset && !stop && (!dev_valid_name(name) || !strcmp(name, "reset") ||
	    strspn(name, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:-") != strlen(name)))
		return -EINVAL;

	mutex_lock(&control_lock);
	if (reset && (!ac2100_collect || session != expected)) {
		ret = -ESTALE;
		goto out;
	}
	if ((stop && !ac2100_collect) || (!reset && !stop && !strcmp(name, lan)))
		goto out;
	/* Keep the same lock order as bind_flow(). A bind between invalidation
	 * and baseline would otherwise retain the previous owner's port_ag. */
	rcu_read_lock();
	spin_lock_bh(&ac2100_foe_lock);
	spin_lock(&bw_lock);
	if (ac2100_hnat_active())
		ac2100_flush_locked(NULL);
	memset(&table, 0, sizeof(table));
	if (!reset)
		strscpy(lan, stop ? "" : name, sizeof(lan));
	session = ktime_get_boottime_ns();
	WRITE_ONCE(ac2100_collect, !stop);
	baseline();
	spin_unlock(&bw_lock);
	spin_unlock_bh(&ac2100_foe_lock);
	rcu_read_unlock();
out:
	mutex_unlock(&control_lock);
	return ret;
}

static const struct file_operations traffic_fops = {
	.owner = THIS_MODULE,
	.open = traffic_open,
	.read = seq_read,
	.write = traffic_write,
	.llseek = seq_lseek,
	.release = single_release,
};

void ac2100_count_init(struct dentry *root)
{
	debugfs_create_file("traffic", 0600, root, NULL, &traffic_fops);
}

void ac2100_count_exit(void)
{
	spin_lock_bh(&bw_lock);
	WRITE_ONCE(ac2100_collect, false);
	lan[0] = 0;
	memset(&table, 0, sizeof(table));
	spin_unlock_bh(&bw_lock);
}
