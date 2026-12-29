/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef AC2100_HNAT_WIFI_H
#define AC2100_HNAT_WIFI_H

#include <linux/netdevice.h>

/* 在 RTNL 保护下登记和撤销主接入点、附加接入点及无线客户端。 */
int ac2100_hnat_wifi_register(struct net_device *dev, bool apcli);
void ac2100_hnat_wifi_unregister(struct net_device *dev);
/* 仅返回 true 时，调用方移交整个以太网帧的所有权。 */
bool ac2100_hnat_wifi_rx(struct sk_buff *skb);
bool ac2100_hnat_wifi_tx(struct sk_buff *skb);
void ac2100_hnat_wifi_flush(const u8 *mac);

#endif
