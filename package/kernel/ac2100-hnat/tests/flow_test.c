// SPDX-License-Identifier: GPL-2.0-only
#include <linux/etherdevice.h>
#include "nf_hnat_mtk.h"
#include "hnat.h"
#include "ac2100.h"
#include "updates.h"
#include "traffic.h"

static struct sk_buff packet;
/* nf_ct_set 使用指针最低三位存放连接跟踪状态。 */
static struct nf_conn connection __aligned(8);
static struct foe_entry flow;
static struct flow_batch batch;
static u8 source[ETH_ALEN] __aligned(2);
static struct bw_table traffic;

#define CHECK(expr) ((expr) ? (void)0 : __builtin_exit(__LINE__))

static void test_traffic(void)
{
	struct bw_meter meter = {};
	struct bw_key client, peer, v6;
	struct bw_host *host;
	unsigned int i;

	/* Opposite directions of a NAT flow must select the same client. */
	flow.bfib1.pkt_type = IPV4_HNAPT;
	flow.ipv4_hnapt.sip = 0xc0a80102;
	flow.ipv4_hnapt.new_sip = 0xcb007101;
	client = bw_foe_key(&flow, BW_UP);
	flow.ipv4_hnapt.dip = 0xcb007101;
	flow.ipv4_hnapt.new_dip = 0xc0a80102;
	peer = bw_foe_key(&flow, BW_DOWN);
	CHECK(client.ip[0] == 0xc0a80102 && peer.ip[0] == client.ip[0]);
	flow.ipv4_hnapt.iblk2.port_mg = 63;
	flow.ipv4_hnapt.iblk2.dp = 2;
	bw_assign(&traffic, &flow, BW_UP);
	CHECK(flow.ipv4_hnapt.iblk2.port_ag == 1);
	bw_assign(&traffic, &flow, BW_DOWN);
	CHECK(flow.ipv4_hnapt.iblk2.port_ag == 2 && flow.ipv4_hnapt.iblk2.dp == 2);
	CHECK(flow.ipv4_hnapt.iblk2.port_mg == 63);
	CHECK(bw_group(&traffic, &peer, BW_DOWN) == 2 && traffic.pairs == 1);
	host = bw_find(&traffic, &client);
	bw_add(host, &host->cpu[0], 1000, 1);
	bw_hardware(&traffic, 1, 1ULL << 34, 2);
	bw_hardware(&traffic, 2, 100, 3);
	CHECK(host->cpu[0] == 1000 && host->ppe[0] == (1ULL << 34));
	CHECK(host->ppe[1] == 100 && host->first == 1 && host->last == 3);

	memset(&flow, 0, sizeof(flow));
	flow.bfib1.pkt_type = IPV6_5T_ROUTE;
	flow.ipv6_5t_route.ipv6_sip0 = client.ip[0];
	flow.ipv6_5t_route.ipv6_dip0 = client.ip[0];
	v6 = bw_foe_key(&flow, BW_UP);
	CHECK(v6.family == AF_INET6 && bw_group(&traffic, &v6, BW_UP) == 3);
	v6 = bw_foe_key(&flow, BW_DOWN);
	CHECK(bw_group(&traffic, &v6, BW_DOWN) == 4);
	bw_assign(&traffic, &flow, BW_DOWN);
	CHECK(flow.ipv6_5t_route.iblk2.port_ag == 4);
	for (i = 2; i < BW_PAIRS; i++) {
		peer.ip[0]++;
		CHECK(bw_group(&traffic, &peer, BW_DOWN) == 2 * (i + 1));
	}
	peer.ip[0]++;
	CHECK(bw_group(&traffic, &peer, BW_UP) == 61);
	CHECK(bw_group(&traffic, &peer, BW_DOWN) == 62);
	bw_hardware(&traffic, 62, 1234, 4);
	CHECK(traffic.hosts[BW_OTHER].ppe[1] == 1234);
	CHECK(host->ppe[1] == 100 && bw_group(&traffic, &client, BW_DOWN) == 2);
	for (i = 0; i < BW_HOSTS; i++) {
		peer.ip[0]++;
		bw_find(&traffic, &peer);
	}
	CHECK(bw_find(&traffic, &peer) == &traffic.hosts[BW_OTHER]);
	CHECK(traffic.used == BW_HOSTS && bw_find(&traffic, &client) == host);
	for (i = 0; i < BW_HOSTS; i++)
		CHECK(bw_find(&traffic, &traffic.hosts[i].key) == &traffic.hosts[i]);
	bw_unmap(&traffic);
	CHECK(!traffic.pairs && !host->group && host->ppe[1] == 100);
	CHECK(bw_group(&traffic, &client, BW_DOWN) == 2);
	CHECK(bw_delta(&meter, 99, 100) == 100);
	CHECK(bw_delta(&meter, 100, 100) == 0);
	CHECK(bw_delta(&meter, 100, 0x100000010ULL) == 0x100000010ULL - 100);
	CHECK(bw_delta(&meter, 3, 4) == 4);
	meter = (struct bw_meter){};
	CHECK(bw_delta(&meter, 55, 0) == 55 && meter.clear_on_read);
	CHECK(bw_delta(&meter, 40, 5) == 45);
	meter = (struct bw_meter){};
	CHECK(bw_delta(&meter, 4096, 128) == 4224 && meter.clear_on_read);
	meter = (struct bw_meter){};
	CHECK(bw_delta(&meter, 0x1ffffffffULL, 0x100000010ULL) == 0x100000010ULL);
	CHECK(!meter.clear_on_read);
	CHECK(bw_delta(&meter, 1, 0) == 0 && !meter.clear_on_read);
	memset(&flow, 0, sizeof(flow));
}

int main(void)
{
	struct flow_update notice = { .generation = 23 };
	unsigned int i;

	test_traffic();
	CHECK(!ac2100_marked(&packet));
	packet.mark = 1;
	CHECK(ac2100_marked(&packet));
	packet.mark = 0;
	nf_ct_set(&packet, &connection, IP_CT_ESTABLISHED);
	CHECK(!ac2100_marked(&packet));
	connection.mark = 0x100;
	CHECK(ac2100_marked(&packet));

	/* 网桥删除 MAC 时需要覆盖下行流量和源地址已经转换的上行流量。 */
	flow.bfib1.pkt_type = IPV4_HNAPT;
	flow.ipv4_hnapt.new_dip = 0xc0a80101;
	flow.ipv4_hnapt.dmac_hi = 0x02112233;
	flow.ipv4_hnapt.dmac_lo = 0x4455;
	put_unaligned_be32(0x02112233, notice.mac);
	put_unaligned_be16(0x4455, notice.mac + 4);
	CHECK(update_matches(&flow, &notice, source, 22, 24));
	notice.mac[5] = 0x56;
	CHECK(!update_matches(&flow, &notice, source, 22, 24));
	ether_addr_copy(source, notice.mac);
	CHECK(update_matches(&flow, &notice, source, 22, 24));

	notice.family = AF_INET;
	notice.valid = true;
	notice.ip[0] = 0xc0a80101;
	CHECK(update_matches(&flow, &notice, source, 22, 24));
	notice.mac[5] = 0x55;
	CHECK(!update_matches(&flow, &notice, source, 22, 24));
	notice.valid = false;
	CHECK(update_matches(&flow, &notice, source, 22, 24));

	flow.bfib1.pkt_type = IPV6_5T_ROUTE;
	flow.ipv6_5t_route.ipv6_dip0 = 0x20010db8;
	flow.ipv6_5t_route.ipv6_dip1 = 0;
	flow.ipv6_5t_route.ipv6_dip2 = 0;
	flow.ipv6_5t_route.ipv6_dip3 = 1;
	notice.valid = true;
	notice.family = AF_INET6;
	notice.ip[0] = 0x20010db8;
	CHECK(!update_matches(&flow, &notice, source, 22, 24));
	notice.ip[3] = 1;
	CHECK(update_matches(&flow, &notice, source, 22, 24));
	CHECK(!update_matches(&flow, &notice, source, 23, 24));
	CHECK(!update_matches(&flow, &notice, source, 24, 24));
	notice.generation = U32_MAX;
	CHECK(update_matches(&flow, &notice, source, U32_MAX - 1, 1));
	CHECK(!update_matches(&flow, &notice, source, 0, 1));

	/* 相同通知使用最新序号。达到队列上限时仍需保留新连接。 */
	merge_update(&batch, &notice);
	notice.generation = 1;
	merge_update(&batch, &notice);
	CHECK(batch.count == 1 && batch.items[0].generation == 1);
	for (i = 2; i <= UPDATE_LIMIT; i++) {
		notice.ip[3] = i;
		merge_update(&batch, &notice);
	}
	CHECK(batch.count == UPDATE_LIMIT);
	notice.generation = 2;
	notice.valid = false;
	merge_update(&batch, &notice);
	CHECK(batch.count == 1);
	CHECK(update_matches(&flow, &batch.items[0], source, 1, 3));
	CHECK(!update_matches(&flow, &batch.items[0], source, 2, 3));
	return 0;
}
