/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef AC2100_HNAT_PRIVATE_H
#define AC2100_HNAT_PRIVATE_H

#include <linux/netfilter.h>
#include <linux/ac2100_hnat.h>
#include <net/netfilter/nf_conntrack.h>
#include <ac2100-hnat-wifi.h>

struct ac2100_counters {
	atomic64_t ext_rx, ext_return, ext_tx, ext_drop, keepalive;
	atomic64_t bound_v4, bound_v6, bound_wifi, bound_apcli, flushed;
};

extern struct ac2100_counters ac2100_stats;
extern spinlock_t ac2100_foe_lock;
extern u32 ac2100_generation;
extern u32 ac2100_bound_generation[AC2100_HNAT_ENTRIES];

static inline bool ac2100_marked(const struct sk_buff *skb)
{
	enum ip_conntrack_info info;
	const struct nf_conn *ct = nf_ct_get(skb, &info);

	return skb->mark || (ct && READ_ONCE(ct->mark));
}

struct net_device *get_dev_from_index(int index);
int get_index_from_dev(const struct net_device *dev);
bool ac2100_is_apcli(unsigned int index);
bool ac2100_deliver_wifi(struct sk_buff *skb);
void ac2100_flush(void);
void ac2100_flush_locked(const u8 *mac);
int ac2100_flow_init(void);
void ac2100_flow_exit(void);
unsigned int ac2100_egress(void *priv, struct sk_buff *skb,
			   const struct nf_hook_state *state);
struct foe_entry ppe_fill_L2_info(struct ethhdr *eth, struct foe_entry entry,
				  struct hnat_hw_path *hw_path);
struct foe_entry ppe_fill_info_blk(struct ethhdr *eth, struct foe_entry entry,
				   struct hnat_hw_path *hw_path);

#endif
