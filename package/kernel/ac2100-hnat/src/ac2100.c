// SPDX-License-Identifier: GPL-2.0-only
#include <linux/bitfield.h>
#include <linux/etherdevice.h>
#include <linux/if_vlan.h>
#include <linux/kstrtox.h>
#include <linux/module.h>
#include <linux/of.h>
#include <linux/platform_device.h>
#include <linux/rtnetlink.h>
#include <linux/seq_file.h>
#include <asm/unaligned.h>
#include <linux/workqueue.h>
#include <net/dsa.h>
#include <net/neighbour.h>
#include <net/switchdev.h>
#include "nf_hnat_mtk.h"
#include "hnat.h"
#include "ac2100.h"
#include "updates.h"
#include "traffic.h"

/* MT7621 的 act_dp 只有六位。使用短编号，避免 ifindex 增长后被截断。 */
struct wifi_port {
	struct net_device __rcu *dev;
	bool apcli;
};

static struct wifi_port ports[MAX_IF_NUM];
/* 路由转发会改写源地址，保留进入 PPE 时的终端地址。 */
static u8 ingress_source[AC2100_HNAT_ENTRIES][ETH_ALEN] __aligned(2);
static unsigned int next_port;
/* 本板为 3 个 DSA LAN 口加 WAN；留出余量，满槽只告警而不否决接口注册。 */
#define AC2100_EGRESS_SLOTS 8
static struct nf_hook_ops wired[AC2100_EGRESS_SLOTS];
struct ac2100_counters ac2100_stats;
DEFINE_SPINLOCK(ac2100_foe_lock);
u32 ac2100_generation;
u32 ac2100_bound_generation[AC2100_HNAT_ENTRIES];

static const struct mtk_hnat_data mt7621_data = {
	.num_of_sch = 2,
	.version = MTK_HNAT_V1_1,
};

struct net_device *get_dev_from_index(int index)
{
	if (index <= 0 || index >= ARRAY_SIZE(ports))
		return NULL;
	return rcu_dereference(ports[index].dev);
}

int get_index_from_dev(const struct net_device *dev)
{
	int i;

	for (i = 1; i < ARRAY_SIZE(ports); i++)
		if (rcu_access_pointer(ports[i].dev) == dev)
			return i;
	return 0;
}

bool ac2100_is_apcli(unsigned int index)
{
	return index && index < ARRAY_SIZE(ports) && READ_ONCE(ports[index].apcli);
}

int ac2100_hnat_wifi_register(struct net_device *dev, bool apcli)
{
	int i;

	ASSERT_RTNL();
	if (!net_eq(dev_net(dev), &init_net))
		return -EOPNOTSUPP;
	if (get_index_from_dev(dev))
		return -EALREADY;
	for (i = 1; i < ARRAY_SIZE(ports); i++) {
		next_port = next_port % MAX_EXT_DEVS + 1;
		if (rcu_access_pointer(ports[next_port].dev))
			continue;
		dev_hold(dev);
		WRITE_ONCE(ports[next_port].apcli, apcli);
		rcu_assign_pointer(ports[next_port].dev, dev);
		return 0;
	}
	return -ENOSPC;
}
EXPORT_SYMBOL_GPL(ac2100_hnat_wifi_register);

void ac2100_hnat_wifi_unregister(struct net_device *dev)
{
	int id;

	ASSERT_RTNL();
	id = get_index_from_dev(dev);
	if (!id)
		return;
	RCU_INIT_POINTER(ports[id].dev, NULL);
	ac2100_flush();
	synchronize_net();
	dev_put(dev);
}
EXPORT_SYMBOL_GPL(ac2100_hnat_wifi_unregister);

#define SCAN_STEP 64
static struct flow_batch pending;

static void clear_entries(const struct flow_update *updates, unsigned int nr,
			  unsigned int first, unsigned int end)
{
	unsigned int i, j, count = 0;

	lockdep_assert_held(&ac2100_foe_lock);
	for (i = first; i < end; i++) {
		struct foe_entry *entry = hnat_priv->foe_table_cpu[0] + i;

		if (!entry_hnat_is_bound(entry))
			continue;
		dma_rmb();
		for (j = 0; j < nr; j++) {
			if (!update_matches(entry, &updates[j], ingress_source[i],
					    ac2100_bound_generation[i], ac2100_generation))
				continue;
			WRITE_ONCE(entry->ipv4_hnapt.info_blk1, 0);
			count++;
			break;
		}
	}
	if (count) {
		dma_wmb();
		hnat_cache_ebl(1);
		atomic64_add(count, &ac2100_stats.flushed);
	}
}

static void apply_updates(struct work_struct *work)
{
	/* 同一 work_struct 的回调串行执行，复用固定的批处理缓冲区。 */
	static struct flow_update updates[UPDATE_LIMIT];
	unsigned int nr, first;

	spin_lock_bh(&ac2100_foe_lock);
	nr = pending.count;
	memcpy(updates, pending.items, nr * sizeof(*updates));
	pending.count = 0;
	spin_unlock_bh(&ac2100_foe_lock);
	if (!nr)
		return;
	for (first = 0; first < AC2100_HNAT_ENTRIES; first += SCAN_STEP) {
		spin_lock_bh(&ac2100_foe_lock);
		clear_entries(updates, nr, first, min(first + SCAN_STEP, AC2100_HNAT_ENTRIES));
		spin_unlock_bh(&ac2100_foe_lock);
		cond_resched();
	}
}
static DECLARE_WORK(update_work, apply_updates);

static void queue_update(struct flow_update *update)
{
	rcu_read_lock();
	if (!ac2100_hnat_active())
		goto out;
	spin_lock_bh(&ac2100_foe_lock);
	WRITE_ONCE(ac2100_generation, ac2100_generation + 1);
	update->generation = ac2100_generation;
	merge_update(&pending, update);
	spin_unlock_bh(&ac2100_foe_lock);
	schedule_work(&update_work);
out:
	rcu_read_unlock();
}

void ac2100_flush_locked(const u8 *mac)
{
	struct flow_update update = {};

	lockdep_assert_held(&ac2100_foe_lock);
	if (mac)
		memcpy(update.mac, mac, ETH_ALEN);
	WRITE_ONCE(ac2100_generation, ac2100_generation + 1);
	update.generation = ac2100_generation;
	clear_entries(&update, 1, 0, AC2100_HNAT_ENTRIES);
}

static void flush_now(const u8 *mac)
{
	rcu_read_lock();
	if (ac2100_hnat_active()) {
		spin_lock_bh(&ac2100_foe_lock);
		ac2100_flush_locked(mac);
		spin_unlock_bh(&ac2100_foe_lock);
	}
	rcu_read_unlock();
}

void ac2100_flush(void)
{
	flush_now(NULL);
}

void ac2100_hnat_wifi_flush(const u8 *mac)
{
	if (mac && !is_zero_ether_addr(mac))
		flush_now(mac);
}
EXPORT_SYMBOL_GPL(ac2100_hnat_wifi_flush);

/* 未命中时 PPE 将内部 VLAN 送回 QDMA，用它恢复初始无线接口。 */
bool ac2100_hnat_wifi_rx(struct sk_buff *skb)
{
	struct net_device *ppd;
	struct ethhdr *eth;
	unsigned int id;
	bool consumed = false;

	memset(skb->ac2100_hnat, 0, sizeof(skb->ac2100_hnat));
	if (ac2100_marked(skb) || skb_headlen(skb) < ETH_HLEN || skb_vlan_tag_present(skb))
		return false;
	eth = (struct ethhdr *)skb->data;
	if (is_multicast_ether_addr(eth->h_dest) ||
	    (eth->h_proto != htons(ETH_P_IP) && eth->h_proto != htons(ETH_P_IPV6)))
		return false;
	rcu_read_lock();
	if (!ac2100_hnat_active())
		goto out;
	id = get_index_from_dev(skb->dev);
	ppd = dev_get_by_name_rcu(&init_net, hnat_priv->ppd);
	if (!id || !netif_carrier_ok(skb->dev) || !ppd ||
	    !netif_running(ppd) || !netif_carrier_ok(ppd))
		goto out;
	skb_reset_mac_header(skb);
	skb_set_network_header(skb, ETH_HLEN);
	skb->protocol = eth->h_proto;
	skb->dev = ppd;
	__vlan_hwaccel_put_tag(skb, htons(ETH_P_8021Q), id);
	ac2100_hnat_set_to_ppe(skb);
	atomic64_inc(&ac2100_stats.ext_rx);
	dev_queue_xmit(skb);
	consumed = true;
out:
	rcu_read_unlock();
	return consumed;
}
EXPORT_SYMBOL_GPL(ac2100_hnat_wifi_rx);

static bool receive_external(struct sk_buff *skb)
{
	struct net_device *dev;
	u16 tci;

	skb_reset_mac_header(skb);
	skb->protocol = eth_hdr(skb)->h_proto;
	if (skb->protocol != htons(ETH_P_8021Q) || !pskb_may_pull(skb, VLAN_ETH_HLEN) ||
	    __vlan_get_tag(skb, &tci) || skb_vlan_pop(skb))
		goto drop;
	dev = get_dev_from_index(tci & VLAN_VID_MASK);
	if (!dev || !netif_running(dev) || !netif_carrier_ok(dev))
		goto drop;
	skb_hnat_iface(skb) = FOE_MAGIC_EXT;
	skb_hnat_info(skb)->wcid = tci & VLAN_VID_MASK;
	skb->protocol = eth_type_trans(skb, dev);
	atomic64_inc(&ac2100_stats.ext_return);
	netif_rx(skb);
	return true;
drop:
	atomic64_inc(&ac2100_stats.ext_drop);
	kfree_skb(skb);
	return true;
}

static bool receive_ethernet(struct sk_buff *skb, u32 rxd4)
{
	unsigned int src = FIELD_GET(GENMASK(21, 19), rxd4);

	memset(skb->ac2100_hnat, 0, sizeof(skb->ac2100_hnat));
	if (unlikely(skb_headlen(skb) < ETH_HLEN))
		return false;
	skb_hnat_entry(skb) = FIELD_GET(GENMASK(13, 0), rxd4);
	skb_hnat_reason(skb) = FIELD_GET(GENMASK(18, 14), rxd4);
	skb_hnat_sport(skb) = src;
	skb_hnat_magic_tag(skb) = HNAT_MAGIC_TAG;
	skb_hnat_iface(skb) = src == NR_GMAC2_PORT ? FOE_MAGIC_GE_WAN : FOE_MAGIC_GE_LAN;
	if (skb_hnat_reason(skb) == HIT_UNBIND_RATE_REACH && skb_hnat_is_hashed(skb)) {
		const struct ethhdr *eth = (const struct ethhdr *)skb->data;

		spin_lock_bh(&ac2100_foe_lock);
		ether_addr_copy(ingress_source[skb_hnat_entry(skb)], eth->h_source);
		spin_unlock_bh(&ac2100_foe_lock);
	}
	/*
	 * LAN 报文仍带 MTK DSA 标签，必须交给正常 DSA RX 路径剥离。
	 * 只有 WAN 直连和 QDMA 回送报文可以在这里直接交给 Wi-Fi。
	 */
	if ((src == NR_GMAC2_PORT || src == NR_QDMA_PORT) &&
	    ac2100_deliver_wifi(skb))
		return true;
	if (src == NR_QDMA_PORT)
		return receive_external(skb);
	return false;
}

static int register_egress(struct net_device *dev)
{
	struct nf_hook_ops *ops;
	int i, err;

	if (!dsa_slave_dev_check(dev) && strcmp(dev->name, hnat_priv->wan))
		return 0;
	for (i = 0; i < ARRAY_SIZE(wired); i++)
		if (wired[i].dev == dev)
			return 0;
	for (i = 0; i < ARRAY_SIZE(wired); i++) {
		ops = &wired[i];
		if (ops->dev)
			continue;
		ops->dev = dev;
		ops->pf = NFPROTO_NETDEV;
		ops->hooknum = NF_NETDEV_EGRESS;
		ops->priority = INT_MAX;
		ops->hook = ac2100_egress;
		err = nf_register_net_hook(&init_net, ops);
		if (err)
			ops->dev = NULL;
		return err;
	}
	return -ENOSPC;
}

static void unregister_egress(struct net_device *dev)
{
	int i;

	for (i = 0; i < ARRAY_SIZE(wired); i++) {
		if (wired[i].dev != dev)
			continue;
		nf_unregister_net_hook(&init_net, &wired[i]);
		wired[i].dev = NULL;
	}
}

/* 调用方持有 RTNL；模块移除时用它统一撤销所有 per-device hook。 */
static void unregister_all_egress(void)
{
	unsigned int i;

	for (i = 0; i < ARRAY_SIZE(wired); i++) {
		if (!wired[i].dev)
			continue;
		nf_unregister_net_hook(&init_net, &wired[i]);
		wired[i].dev = NULL;
	}
}

static void cleanup_egress(void)
{
	rtnl_lock();
	unregister_all_egress();
	rtnl_unlock();
}

static int device_event(struct notifier_block *nb, unsigned long event, void *info)
{
	struct net_device *dev = netdev_notifier_info_to_dev(info);
	int err;

	if (!net_eq(dev_net(dev), &init_net))
		return NOTIFY_DONE;
	switch (event) {
	case NETDEV_REGISTER:
		err = register_egress(dev);
		if (err)
			pr_warn_ratelimited("ac2100-hnat: cannot watch %s: %d\n",
					    dev->name, err);
		return NOTIFY_DONE;
	case NETDEV_CHANGENAME:
		unregister_egress(dev);
		ac2100_flush();
		err = register_egress(dev);
		if (err)
			pr_warn_ratelimited("ac2100-hnat: cannot watch %s: %d\n",
					    dev->name, err);
		return NOTIFY_DONE;
	case NETDEV_CHANGE:
		if (ac2100_is_apcli(get_index_from_dev(dev)) ||
		    dsa_slave_dev_check(dev) || !strcmp(dev->name, hnat_priv->wan))
			ac2100_flush();
		break;
	case NETDEV_UNREGISTER:
		unregister_egress(dev);
		fallthrough;
	case NETDEV_DOWN:
	case NETDEV_CHANGEADDR:
	case NETDEV_CHANGEMTU:
	case NETDEV_CHANGEUPPER:
		ac2100_flush();
		break;
	}
	return NOTIFY_DONE;
}

static struct notifier_block devices = { .notifier_call = device_event };

/* 模块可能在接口创建后才加载（例如默认关闭无线、稍后启用 HNAT）。 */
static int register_existing_egress(void)
{
	struct net_device *dev;
	int err = 0;

	rtnl_lock();
	for_each_netdev(&init_net, dev) {
		if (!dsa_slave_dev_check(dev) && strcmp(dev->name, hnat_priv->wan))
			continue;
		err = register_egress(dev);
		if (err) {
			pr_err("ac2100-hnat: cannot watch %s: %d\n", dev->name, err);
			break;
		}
	}
	rtnl_unlock();
	return err;
}

static int neighbor_event(struct notifier_block *nb, unsigned long event, void *info)
{
	struct neighbour *n = info;
	struct flow_update update = {};
	unsigned int i;
	u8 state;
	bool dead;

	if (event != NETEVENT_NEIGH_UPDATE || n->dev->addr_len != ETH_ALEN ||
	    !net_eq(dev_net(n->dev), &init_net) ||
	    (n->tbl->family != AF_INET && n->tbl->family != AF_INET6))
		return NOTIFY_DONE;
	state = READ_ONCE(n->nud_state);
	dead = READ_ONCE(n->dead);
	if (!dead && !(state & (NUD_CONNECTED | NUD_STALE | NUD_FAILED)))
		return NOTIFY_DONE;
	update.family = n->tbl->family;
	update.valid = !dead && (state & NUD_VALID);
	neigh_ha_snapshot(update.mac, n, n->dev);
	for (i = 0; i < (update.family == AF_INET ? 1 : 4); i++)
		update.ip[i] = get_unaligned_be32(n->primary_key + i * sizeof(u32));
	queue_update(&update);
	return NOTIFY_DONE;
}

static struct notifier_block neighbors = { .notifier_call = neighbor_event };

static int fdb_event(struct notifier_block *nb, unsigned long event, void *info)
{
	const struct switchdev_notifier_fdb_info *fdb = info;
	struct flow_update update = {};

	/* 网桥在 MAC 迁移时会先通知删除旧端口上的表项。 */
	if (event != SWITCHDEV_FDB_DEL_TO_DEVICE || fdb->is_local ||
	    !net_eq(dev_net(switchdev_notifier_info_to_dev(info)), &init_net))
		return NOTIFY_DONE;
	memcpy(update.mac, fdb->addr, ETH_ALEN);
	if (is_valid_ether_addr(update.mac))
		queue_update(&update);
	return NOTIFY_DONE;
}

static struct notifier_block fdb_events = { .notifier_call = fdb_event };

static int start_engine(void __iomem *base, void *table, dma_addr_t dma)
{
	int err = ac2100_sdk_start(base, table, dma);

	if (err)
		return err;
	memset(ingress_source, 0, sizeof(ingress_source));
	ac2100_count_start(base);
	WRITE_ONCE(ac2100_generation, ac2100_generation + 1);
	set_gmac_ppe_fwd(NR_GMAC1_PORT, 1);
	set_gmac_ppe_fwd(NR_GMAC2_PORT, 1);
	return 0;
}

static void stop_engine(void)
{
	/* FE 已经禁止新回调并等待 RCU 读者退出，释放流表前等待扫描结束。 */
	cancel_work_sync(&update_work);
	pending.count = 0;
	ac2100_count_stop();
	ac2100_sdk_stop();
}

static const struct ac2100_hnat_ops operations = {
	.eth_rx = receive_ethernet,
	.fe_start = start_engine,
	.fe_stop = stop_engine,
};

/*
 * The wireless modules refer to the exported HNAT helpers, so the kernel
 * module loader may load mtkhnat as their dependency.  Keep that load inert
 * until the UCI-controlled service explicitly enables the engine.
 */
static DEFINE_MUTEX(ac2100_enable_lock);
static bool ac2100_ready;
static bool ac2100_enabled;

static int ac2100_set_enabled(bool enabled)
{
	int err = 0;

	lockdep_assert_held(&ac2100_enable_lock);
	if (enabled == ac2100_enabled)
		return 0;
	if (enabled) {
		if (!ac2100_ready)
			return -ENODEV;
		err = ac2100_hnat_register(&operations);
		if (err)
			return err;
	} else {
		ac2100_hnat_unregister(&operations);
	}
	WRITE_ONCE(ac2100_enabled, enabled);
	return 0;
}

static int ac2100_enable_set(const char *val, const struct kernel_param *kp)
{
	bool enabled;
	int err;

	err = kstrtobool(val, &enabled);
	if (err)
		return err;
	mutex_lock(&ac2100_enable_lock);
	err = ac2100_set_enabled(enabled);
	mutex_unlock(&ac2100_enable_lock);
	return err;
}

static int ac2100_enable_get(char *buf, const struct kernel_param *kp)
{
	return snprintf(buf, PAGE_SIZE, "%d\n", READ_ONCE(ac2100_enabled));
}

static const struct kernel_param_ops ac2100_enable_ops = {
	.set = ac2100_enable_set,
	.get = ac2100_enable_get,
};

module_param_cb(enable, &ac2100_enable_ops, &ac2100_enabled, 0644);
MODULE_PARM_DESC(enable, "Activate the AC2100 HNAT frame engine");

static int status_show(struct seq_file *s, void *unused)
{
	unsigned int i, bound = 0;
	bool active, requested = READ_ONCE(ac2100_enabled);
	bool registered;

	rcu_read_lock();
	registered = ac2100_hnat_registered();
	active = ac2100_hnat_active();
	if (active)
		for (i = 0; i < hnat_priv->foe_etry_num; i++)
			if (entry_hnat_is_bound((&hnat_priv->foe_table_cpu[0][i])))
				bound++;
	for (i = 1; i < ARRAY_SIZE(ports); i++) {
		struct net_device *dev = get_dev_from_index(i);

		if (dev)
			seq_printf(s, "port %u %s %s\n", i, dev->name,
				   ac2100_is_apcli(i) ? "apcli" : "ap");
	}
	rcu_read_unlock();
	seq_printf(s, "requested %u\nregistered %u\npending %u\nactive %u\nentries %u\nbound %u\n",
		   requested, registered, requested && !active,
		   active, hnat_priv->foe_etry_num, bound);
#define COUNTER(n) seq_printf(s, #n " %lld\n", atomic64_read(&ac2100_stats.n))
	COUNTER(ext_rx);
	COUNTER(ext_return);
	COUNTER(ext_tx);
	COUNTER(ext_drop);
	COUNTER(keepalive);
	COUNTER(bound_v4);
	COUNTER(bound_v6);
	COUNTER(bound_wifi);
	COUNTER(bound_apcli);
	COUNTER(flushed);
#undef COUNTER
	return 0;
}
DEFINE_SHOW_ATTRIBUTE(status);

static int load_names(struct mtk_hnat *h)
{
	struct device_node *np = h->dev->of_node;
	const char *lan, *wan, *ppd;
	u32 gmacs, ppes;

	if (of_property_read_string(np, "mtketh-lan", &lan) ||
	    of_property_read_string(np, "mtketh-wan", &wan) ||
	    of_property_read_string(np, "mtketh-ppd", &ppd) ||
	    of_property_read_u32(np, "mtketh-max-gmac", &gmacs) || gmacs != 2 ||
	    of_property_read_u32(np, "mtketh-ppe-num", &ppes) || ppes != 1)
		return -EINVAL;
	if (strscpy(h->lan, lan, sizeof(h->lan)) < 0 ||
	    strscpy(h->wan, wan, sizeof(h->wan)) < 0 ||
	    strscpy(h->ppd, ppd, sizeof(h->ppd)) < 0 ||
	    !strcmp(lan, wan) || strcmp(lan, ppd))
		return -EINVAL;
	h->gmac_num = gmacs;
	h->ppe_num = ppes;
	return 0;
}

static int ac2100_probe(struct platform_device *pdev)
{
	struct mtk_hnat *h;
	int err;

	/* A build-only module must not install flow hooks on a native PPE. */
	if (!IS_ENABLED(CONFIG_AC2100_SDK_HNAT))
		return -ENODEV;
	if (!of_machine_is_compatible("xiaomi,mi-router-ac2100") &&
	    !of_machine_is_compatible("xiaomi,redmi-router-ac2100"))
		return -ENODEV;
	h = devm_kzalloc(&pdev->dev, sizeof(*h), GFP_KERNEL);
	if (!h)
		return -ENOMEM;
	h->dev = &pdev->dev;
	h->data = &mt7621_data;
	h->foe_etry_num = AC2100_HNAT_ENTRIES;
	h->etry_num_cfg = TABLE_8K;
	err = load_names(h);
	if (err)
		return err;
	hnat_priv = h;
	err = ac2100_flow_init();
	if (err)
		goto wait_flows;
	err = register_netdevice_notifier(&devices);
	if (err)
		goto remove_flows;
	err = register_netevent_notifier(&neighbors);
	if (err)
		goto remove_devices;
	err = register_switchdev_notifier(&fdb_events);
	if (err)
		goto remove_neighbors;
	err = register_existing_egress();
	if (err)
		goto remove_fdb;
	h->root = debugfs_create_dir("ac2100_hnat", NULL);
	debugfs_create_file("status", 0400, h->root, h, &status_fops);
	ac2100_count_init(h->root);
	mutex_lock(&ac2100_enable_lock);
	ac2100_ready = true;
	mutex_unlock(&ac2100_enable_lock);
	return 0;

remove_fdb:
	unregister_switchdev_notifier(&fdb_events);
remove_neighbors:
	unregister_netevent_notifier(&neighbors);
remove_devices:
	unregister_netdevice_notifier(&devices);
	cleanup_egress();
remove_flows:
	ac2100_flow_exit();
wait_flows:
	synchronize_net();
	return err;
}

static int ac2100_remove(struct platform_device *pdev)
{
	mutex_lock(&ac2100_enable_lock);
	ac2100_ready = false;
	ac2100_set_enabled(false);
	mutex_unlock(&ac2100_enable_lock);
	debugfs_remove_recursive(hnat_priv->root);
	ac2100_count_exit();
	unregister_switchdev_notifier(&fdb_events);
	unregister_netevent_notifier(&neighbors);
	unregister_netdevice_notifier(&devices);
	cleanup_egress();
	ac2100_flow_exit();
	synchronize_net();
	return 0;
}

static const struct of_device_id ac2100_match[] = {
	{ .compatible = "mediatek,mtk-hnat_v1" },
	{}
};
MODULE_DEVICE_TABLE(of, ac2100_match);

static struct platform_driver ac2100_driver = {
	.driver = {
		.name = "ac2100-hnat",
		.of_match_table = ac2100_match,
		.suppress_bind_attrs = true,
	},
	.remove = ac2100_remove,
};
module_platform_driver_probe(ac2100_driver, ac2100_probe);
