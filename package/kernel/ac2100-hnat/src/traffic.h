/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef AC2100_TRAFFIC_H
#define AC2100_TRAFFIC_H

#include <linux/jhash.h>
#include <linux/netfilter.h>

/* MT7621 IB2.port_ag is 6 bits. Do not use 0 or the disabled value 63.
 * Groups 61 and 62 collect traffic beyond the individually tracked pairs. */
#define BW_HOSTS 128
#define BW_PAIRS 30
#define BW_OTHER BW_HOSTS
#define BW_LAST_GROUP (2 * (BW_PAIRS + 1))

enum bw_dir { BW_NONE, BW_UP, BW_DOWN };
struct bw_key {
	u32 ip[4]; /* host byte order, like the FOE tuples */
	u8 family;
};

struct bw_host {
	struct bw_key key;
	u64 cpu[2], ppe[2];
	u64 first, last;
	u8 group, next;
};

struct bw_table {
	struct bw_host hosts[BW_HOSTS + 1];
	u8 buckets[BW_HOSTS]; /* 1-based chains, including when the table is full */
	u8 used;
	u8 owner[BW_PAIRS + 1];
	u8 pairs;
};

struct bw_meter {
	u64 last;
	bool clear_on_read;
};

/* A disappearing counter indicates destructive reads. Keep both samples
 * in that case. Never turn a reset into an unsigned multi-exabyte delta. */
static inline u64 bw_delta(struct bw_meter *m, u64 a, u64 b)
{
	u64 old = m->last;

	if (m->clear_on_read)
		return a + b;
	/* On a busy link the second read can already contain a few packets.
	 * A torn first sample at low-word rollover differs by less than 2x. */
	if (!old && a > b && b <= (a >> 1)) {
		m->clear_on_read = true;
		return a + b;
	}
	m->last = b;
	return b >= old ? b - old : b;
}

static inline struct bw_host *bw_find(struct bw_table *t, const struct bw_key *key)
{
	u32 hash = jhash2(key->ip, key->family == AF_INET ? 1 : 4, key->family);
	u8 *bucket = &t->buckets[hash % BW_HOSTS];
	struct bw_host *h;
	unsigned int i;

	BUILD_BUG_ON(BW_HOSTS > U8_MAX);
	for (i = *bucket; i && i <= BW_HOSTS; i = h->next) {
		h = &t->hosts[i - 1];
		if (h->key.family == key->family && h->key.ip[0] == key->ip[0] &&
		    (key->family == AF_INET || (h->key.ip[1] == key->ip[1] &&
		     h->key.ip[2] == key->ip[2] && h->key.ip[3] == key->ip[3])))
			return h;
	}
	if (t->used == BW_HOSTS)
		return &t->hosts[BW_OTHER];
	h = &t->hosts[t->used++];
	h->key = *key;
	h->next = *bucket;
	*bucket = t->used;
	return h;
}

static inline u8 bw_group(struct bw_table *t, const struct bw_key *key, enum bw_dir dir)
{
	struct bw_host *h = bw_find(t, key);

	if (!h->group) {
		if (t->pairs == BW_PAIRS || h == &t->hosts[BW_OTHER])
			return 2 * BW_PAIRS + dir;
		t->owner[t->pairs] = h - t->hosts;
		h->group = 2 * t->pairs++ + 1;
	}
	return h->group + dir - BW_UP;
}

static inline void bw_add(struct bw_host *h, u64 *counter, u64 bytes, u64 now)
{
	if (!bytes)
		return;
	if (!h->first)
		h->first = now;
	h->last = now;
	*counter += bytes;
}

/* Never transfer a live pair to another address. Only clear mappings after
 * the FE has stopped or all bound entries have been invalidated. */
static inline void bw_unmap(struct bw_table *t)
{
	while (t->pairs)
		t->hosts[t->owner[--t->pairs]].group = 0;
}

static inline void bw_hardware(struct bw_table *t, unsigned int group, u64 bytes, u64 now)
{
	unsigned int pair = (group - 1) / 2;
	unsigned int id = pair < t->pairs ? t->owner[pair] : BW_OTHER;
	struct bw_host *h = &t->hosts[id];

	bw_add(h, &h->ppe[(group - 1) % 2], bytes, now);
}

/* Use the client before SNAT for uploads and after DNAT for downloads. */
static inline struct bw_key bw_foe_key(const struct foe_entry *e, enum bw_dir dir)
{
	const struct hnat_ipv6_5t_route *v6 = &e->ipv6_5t_route;
	bool up = dir == BW_UP;

	if (IS_IPV4_HNAPT(e))
		return (struct bw_key){ .family = AF_INET,
			.ip = { up ? e->ipv4_hnapt.sip : e->ipv4_hnapt.new_dip } };
	return (struct bw_key){ .family = AF_INET6, .ip = {
		up ? v6->ipv6_sip0 : v6->ipv6_dip0, up ? v6->ipv6_sip1 : v6->ipv6_dip1,
		up ? v6->ipv6_sip2 : v6->ipv6_dip2, up ? v6->ipv6_sip3 : v6->ipv6_dip3 } };
}

static inline void bw_assign(struct bw_table *t, struct foe_entry *e, enum bw_dir dir)
{
	struct bw_key key = bw_foe_key(e, dir);
	struct hnat_info_blk2 *info = IS_IPV4_HNAPT(e) ?
		&e->ipv4_hnapt.iblk2 : &e->ipv6_5t_route.iblk2;

	info->port_ag = bw_group(t, &key, dir);
}

extern bool ac2100_collect;
enum bw_dir ac2100_count_forward(struct sk_buff *skb, const struct nf_hook_state *state);
void ac2100_count_bind(struct foe_entry *e, enum bw_dir dir);
void ac2100_count_start(void __iomem *base);
void ac2100_count_stop(void);
void ac2100_count_init(struct dentry *root);
void ac2100_count_exit(void);

#endif
