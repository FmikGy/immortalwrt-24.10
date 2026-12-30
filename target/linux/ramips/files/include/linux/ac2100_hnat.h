/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef _LINUX_AC2100_HNAT_H
#define _LINUX_AC2100_HNAT_H

#include <linux/skbuff.h>

#define AC2100_HNAT_ENTRIES	8192U
#define AC2100_HNAT_ENTRY_SIZE	80U

/*
 * 注册和注销由模块在 RTNL 之外调用。核心层依次获取 RTNL 和内部互斥锁。
 * fe_start、fe_stop 在这两把锁下运行，回调不能再次获取 RTNL。
 * FE 寄存器映射由以太网驱动持有，仅在成功启动至停止期间有效。
 * DMA 表由以太网设备持有，模块在每次启动时等待 PPE 空闲后重新初始化。
 * eth_rx 在 RCU 读侧运行，返回 true 表示接管整个以太网帧。
 */
struct ac2100_hnat_ops {
	bool (*eth_rx)(struct sk_buff *skb, u32 rxd4);
	int (*fe_start)(void __iomem *base, void *table, dma_addr_t dma);
	void (*fe_stop)(void);
};

int ac2100_hnat_register(const struct ac2100_hnat_ops *ops);
void ac2100_hnat_unregister(const struct ac2100_hnat_ops *ops);

#if IS_ENABLED(CONFIG_AC2100_HNAT_API)
/* 以太网驱动持有 RTNL，在首个端口启动和最后一个端口停用时调用。 */
int ac2100_hnat_fe_start(void __iomem *base, struct device *dma_dev);
void ac2100_hnat_fe_stop(void);
bool ac2100_hnat_eth_rx(struct sk_buff *skb, u32 rxd4);
bool ac2100_hnat_active(void);
bool ac2100_hnat_registered(void);

/* SDK 回送帧复用已清空的描述符，排队规则可以独立使用 skb->cb。 */
#define AC2100_HNAT_TO_PPE	0x78681415U

static inline void ac2100_hnat_set_to_ppe(struct sk_buff *skb)
{
	skb->ac2100_hnat[2] = AC2100_HNAT_TO_PPE;
}

static inline bool ac2100_hnat_is_to_ppe(const struct sk_buff *skb)
{
	return skb->ac2100_hnat[2] == AC2100_HNAT_TO_PPE;
}
#else
static inline int ac2100_hnat_fe_start(void __iomem *base, struct device *dma_dev)
{
	return 0;
}

static inline void ac2100_hnat_fe_stop(void)
{
}

static inline bool ac2100_hnat_eth_rx(struct sk_buff *skb, u32 rxd4)
{
	return false;
}

static inline bool ac2100_hnat_active(void)
{
	return false;
}

static inline bool ac2100_hnat_registered(void)
{
	return false;
}

static inline bool ac2100_hnat_is_to_ppe(const struct sk_buff *skb)
{
	return false;
}
#endif
#endif /* _LINUX_AC2100_HNAT_H */
