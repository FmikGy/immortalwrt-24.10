# 小米路由器 AC2100 厂商 Wi‑Fi / HNAT 移植

本文记录在 ImmortalWrt 24.10（Linux 6.6）上移植 Padavanonly 的 MT7603E、MT7615D 和
HNAT 的本地实现。实现主要针对 `xiaomi_mi-router-ac2100`；包依赖同时允许红米
AC2100，但红米尚未实机验证。

## 与参考实现的关系

内核驱动和 HNAT 源码来自 `padavanonly/immortalwrt` 提交
`edd25462a13ab1fde900869b4d1464601d857dc3`，构建时通过 `include/ac2100-sdk.mk`
下载并校验 SHA-256，不把厂商源码复制进本仓库。6.18 上的
[chaos-lsc/immortalwrt](https://github.com/chaos-lsc/immortalwrt) 移植被用作接口
适配和测试设计的参考；本项目重新适配了 24.10 的 Linux 6.6、netifd、LuCI 和
OpenWrt 内核补丁栈。

保留 24.10 的 DSA、MT7530 和 `mtk_eth_soc`。HNAT 模块接入现有以太网驱动的
发送、接收和流表路径，不再引入旧版的 mediateksdk 以太网驱动或 GSW/swconfig
交换机栈。1100 MHz 超频补丁未被改动。

## 组成

- `kmod-ac2100-mt7603e`、`kmod-ac2100-mt7615d`：2.4/5 GHz 厂商无线模块。通过
  NVMEM 只读读取 `factory` 的校准数据；固件和策略表由固定版本源码生成。
- `kmod-ac2100-hnat` 提供 SDK HNAT 流表引擎、`nftables-json` 和 `flock` 依赖。
  运行时由独立的 UCI 开关控制是否激活。包内安装 firewall4 的前置钩子
  `/etc/firewall4.d/pre/10-ac2100-hnat` 和后置钩子 `/etc/firewall4.d/post/99-ac2100-hnat`。
- `ac2100-wifi`：netifd 无线驱动脚本、UCI 配置生成、状态后端和定制 LuCI
  无线页面。补丁以镜像根文件系统覆盖层方式安装，不修改上游 LuCI 源文件。
- `ac2100-bndstrg`：802.11k/v 双频引导服务，依赖驱动返回的信号和终端状态。
- `luci-app-ac2100-hnat` 在一个 LuCI 插件中提供加速设置、流量统计和统计设置。
  厂商预设内置该插件，HNAT 与流量采集分别控制，默认均关闭。

## 构建

```sh
cp configs/ac2100-vendor.config .config
./scripts/feeds update -a
./scripts/feeds install -a -p luci
make defconfig
make -j"$(nproc)" download
make -j"$(nproc)"
```

厂商镜像需要移除 `kmod-mt7603`、`kmod-mt7615e`、`kmod-mt7615-firmware` 和
`wpad`，否则会与厂商模块或控制面冲突。`configs/ac2100-vendor.config` 已作此选择。
原版 `mt76` 构建仍用 `configs/ac2100-stock.config`，两者不共用同一个 `.config`。

### HNAT 编译与硬件归属

| `CONFIG_PACKAGE_kmod-ac2100-hnat` | `CONFIG_AC2100_HNAT_API` | `CONFIG_AC2100_SDK_HNAT` | AC2100 的 PPE |
| --- | --- | --- | --- |
| 未选 | 关 | 关 | 原生驱动 |
| `m`，包括 stock 加 `CONFIG_ALL_KMODS=y` | 开 | 关 | 原生驱动 |
| `y`，随镜像安装 | 开 | 开 | 为 SDK 预留 |

只编译备用包时，内核仍提供 SDK 所需的 `sk_buff` 字段和回调接口。原生 PPE/TC
和 DSA 去标签路径保持启用，SDK 注册会返回 `-EOPNOTSUPP`。只有选为 `y` 时，
厂商无线模块才引用 HNAT 符号。已刷入 `m` 配置的机器需要换用带 HNAT 的内核和
配套模块才能接管 PPE。执行 `make defconfig` 后可在仓库根目录运行
`sh package/kernel/ac2100-hnat/tests/config.sh` 检查配置合并结果。

## 默认状态和安全行为

- 首次出现 `/etc/config/wireless` 时，两个频段均为关闭状态，生成的默认 AP 使用
  WPA2-PSK/AES 和随机密钥，不会自动建立开放无线网络。通过有线 LuCI 启用无线
  并修改名称、密钥和信道后才能使用。配置权限为 0600。
- 从原版 `mt76` 镜像保留配置切换到厂商版时，原有 `radio0` 等配置不会被删除；
  新的 `ac2100_*` 频段以关闭状态建立，需要在自定义无线页面重新配置。厂商版之间
  的保留配置升级会保留已启用的配置。
- 双频引导默认关闭。页面只在两个频段都启用、主网络设置兼容时才允许开启。
  netifd 的 setup 请求使用每个频段独立的数字编号。生成驱动配置时按 UCI 中未停用的
  接口顺序匹配编号，STA 也占用编号。首个实际启用的 AP 必须对应本频段的主网络
  `ac2100_ap2g` 或 `ac2100_ap5g`，并且网络、名称和认证参数要与当前配置一致。
- `bandsteering` 和 `irq_affinity` 接受 `1/true/yes/on` 及 `0/false/no/off`。
  netifd 将这两个选项按字符串传给无线脚本，以保留布尔别名。升级时将开关规范为
  `1/0`。双频引导只允许未设置开关的一侧继承另一侧的选择，显式关闭优先。
- 在 `ac2100_2g` 和 `ac2100_5g` 两个 mtwifi 设备上，射频和网络的 `disabled`
  以及网络的 `hidden`、`isolate`、`ieee80211k`、`bss_transition` 同样支持上述写法。
  netifd 在分配接口编号前处理这些开关，升级时会将已有的别名转换成数字。
  运行时兼容需要本分支的 netifd 补丁，升级时请同时更新 netifd 和 ac2100-wifi。
  无线页面的「启用无线」控制整个频段。要重新启用单独关闭的主网络、访客网络或
  无线客户端，请编辑对应网络并勾选「启用网络」。仅打开射频会保留各网络的开关。
- 引导服务在向 procd 注册前先运行 `ac2100-bndstrg --check`。2.4 GHz 的
  `steer_rssi` 范围为 −100 到 −20 dBm，5 GHz 为 −105 到 −25 dBm，前者必须更大。
  `steer_dwell` 为 2 到 300 秒，`steer_cooldown` 为 20 到 3600 秒，均配置在
  2.4 GHz 设备上。运行时参数不合法会记录具体错误并撤下引导实例，保留基础 AP。
  修正参数并重载无线后可恢复。保留配置升级遇到非法参数时会保留原值，关闭双频引导，
  需在修正后重新开启。
- 首次切换客户端隔离时，无线脚本忽略 netifd 回填的 AP 和 STA 运行数据
  `data.ifname` 等，通过 `iwpriv` 更新。接口顺序、网络、网桥、信道或密钥变化
  仍会重载对应频段。在线更新失败时保留原有的驱动重载恢复流程。
- 5 GHz 的“中断亲和性优化”可由 `wireless.ac2100_5g.irq_affinity=1` 或页面开关
  启用，默认关闭。只在允许 CPU 为 `0-3` 且当前有效亲和性为 CPU0 时，把 5 GHz
  中断移到 CPU3。单独切换此开关无需重载模块。关闭选项或停止无线时，只有设备
  IRQ 未变、允许列表和实际生效值都仍为 `3`，才恢复原始允许列表 `0-3`。
- HNAT 的 UCI 配置初始为关闭。**只要厂商内核的 `CONFIG_AC2100_SDK_HNAT` 生效，
  `mtk_eth_soc` 就会在 probe 时关闭原生 PPE/TC 硬件卸载和硬件 DSA 去标签；运行时
  关闭 HNAT 不会回退到原生硬件卸载。**这是避免两个流卸载引擎及两种 DSA 处理方式
  冲突的有意取舍。默认情况下需要 HNAT 才能使用硬件转发，否则转发走 CPU 软件路径；
  当前 firewall4 默认配置中的 `flow_offloading=1` 在这时只是软件流卸载，
  `flow_offloading_hw=1` 也不会得到已禁用的原生 PPE。
- `fw4 start`、`reload` 和 `restart` 在锁内读取最新 ubus 数据，生成临时状态文件和规则，
  经过 `nft -c` 和前置钩子后才向 nft 提交。渲染、预检、前置钩子或提交失败时返回非零，
  不发布临时状态，也不执行脚本 include。首次启动失败可修正后直接重试。重载保留动态集合，
  重启则在同一个 nft 事务中删除旧表并创建新表。以上行为也适用于 init 和热插拔触发的重载。
- 前置钩子收到 `FW4_RULESET` 指向的临时规则文件，重启与启动使用同一个 `start` 参数。
  HNAT 已请求启用时，`ac2100-hnat reconcile` 检查 UCI 卸载选项，并在需要时用同一批
  `nft -c` 命令解析候选规则及其嵌套 include，再列出流表。发现流表或无法确认时会尝试
  关闭 HNAT。若无法关闭，前置钩子会阻止提交。
- nft 提交成功后才替换 `fw4.state`，执行脚本 include，最后运行后置钩子核对实际流表。
  脚本新增的流表只能在执行后被检查。已提交的 nft 事务与钩子的外部操作无法互相回滚。
  直接在 fw4 之外修改 nft 规则不会触发这些钩子，使用自定义流表前应先停用 HNAT。
- HNAT 启动和重载时先取得 fw4 锁，再取得 HNAT 锁。锁忙时会记录错误并返回失败，
  可在 fw4 完成后重试。启动和前置钩子对两个流卸载选项均识别 `1/on/yes/true`。
  执行 `nft list flowtables` 成功且无流表时才允许启用。命令缺失或查询失败时，
  服务会尝试关闭 HNAT、记录错误并返回失败。关闭 firewall 流卸载不会自动启用
  HNAT，需要显式重载 HNAT 服务。
- LAN 使用 DSA，入站帧在正常网络栈处理前仍带 MTK DSA 标签。为避免把标签直接送入
  Wi‑Fi 驱动，当前只有 WAN 和内部 QDMA 回送来源会执行 `eth_rx` 的 Wi‑Fi 直接投递；
  LAN DSA 入站帧回到正常 DSA/转发路径处理。WAN→Wi‑Fi 的厂商快速路径保留，LAN→Wi‑Fi
  不经过这条直接快速路径，需要在实机上确认其吞吐和功能。

启用 HNAT 前先关闭 firewall4 的流卸载，再打开开关：

```sh
uci set firewall.@defaults[0].flow_offloading=0
uci set firewall.@defaults[0].flow_offloading_hw=0
uci commit firewall
/etc/init.d/firewall restart
uci set ac2100_hnat.main.enabled=1
uci commit ac2100_hnat
/etc/init.d/ac2100-hnat start
```

厂商预设的无线模块会引用 HNAT 导出的符号，内核可能因模块依赖自动加载 `mtkhnat`。此时模块保持
未激活状态，只有启动脚本检查通过后写入 `/sys/module/mtkhnat/parameters/enable` 才会
启动流表引擎。`enable=1` 表示已请求启用，若当时没有已打开的以太网接口，引擎会一直
保持待命，直到首个接口启动。`/sys/kernel/debug/ac2100_hnat/status` 分别显示
`requested`（UCI 请求已生效）、`registered`（驱动已登记 owner）、`pending`
（已请求但引擎尚未启动）和 `active`（PPE 已运行）。关闭引擎：

```sh
uci set ac2100_hnat.main.enabled=0
uci commit ac2100_hnat
/etc/init.d/ac2100-hnat stop
```

### LuCI 网络加速

使用 `configs/ac2100-vendor.config` 编译会内置 `luci-app-ac2100-hnat`。小米和
Redmi AC2100 的旧配置或自定义配置只要同时内置 `ac2100-wifi` 和
`kmod-ac2100-hnat`，执行 `make defconfig` 时也会默认选中插件。可在
`make menuconfig` 的 LuCI → Applications 中取消选择，明确关闭的设置会保留。

打开「网络 → 网络加速」，可在「加速设置」「流量统计」「统计设置」三个标签页间切换。
每次只加载当前页面需要的表单和轮询。旧的流量明细和设置书签仍然有效。

#### 加速设置

在「加速设置」选择「关闭」「软件流量卸载」或「硬件加速（MTK HNAT）」，
点击「保存并应用」。安装插件不会自动开启 HNAT。该页面依赖本分支的
`kmod-ac2100-hnat` 和配套 firewall4，原版内核不能通过单独安装插件启用 SDK HNAT。

页面单独应用 `ac2100_hnat.main.enabled` 及防火墙默认段的 `flow_offloading`、
`flow_offloading_hw`、`fullcone`。厂商预设将 PPE 留给 HNAT，因此三种模式都会
关闭防火墙的原生硬件卸载。FullCone 选项只影响 IPv4，实际生效需要内核支持和
相应区域的 NAT 规则。若防火墙或 HNAT 还有未应用的更改，请先应用或撤销。

插件从磁盘读取配置，提交和回滚时都绕过 UCI 公共暂存区。如果切换期间其他进程
暂存了修改，插件会保留这些修改并暂停后续重载或启动。处理完待应用的修改后，
请核对「运行状态」，必要时重新应用所需模式。并发提交已改动的同一选项会保留
外部写入值，页面会提示原配置未完整恢复。

切换到 HNAT 时会预检候选规则，重载后再检查实际流表。遇到冲突、重载或驱动
启动失败时，插件尝试恢复原配置，同时核对流表及其接口、驱动启用请求。
可用 `ubus call luci.ac2100-hnat status` 和 `nft list flowtables` 核对实际状态。
只读用户可以查看状态，应用和恢复需要 `luci-app-ac2100-hnat` 的写权限。

如果自定义脚本在重载后创建冲突流表，普通回滚会保留该表，软件卸载可能无法恢复。
页面会列出地址族、所属表和流表名。先停用创建冲突流表的脚本。若保存的模式是
软件卸载、HNAT 已停用、默认流表缺失且仅有一个 `inet fw4` 自定义流表，可以点击
「恢复软件卸载…」。确认后插件会复核配置版本和流表标识，再执行 `fw4 restart`。
**重建会删除该表内的自定义流表并清空动态集合，可能影响已有连接。** 如需保留
这些对象，请取消并手工处理冲突。常规切换和失败回滚都不会自动重建 fw4 表。

页面每 10 秒刷新运行状态，不会覆盖尚未提交的选择。「流表占用」是当前已绑定的
条目数与总容量。IPv4、IPv6、无线及中继绑定次数和无线转发包数从驱动加载起
累计，中继计入无线。统计需要挂载 debugfs，缺少统计时页面会提示。

#### 安装与升级

从 `2.0-r1` 起，`luci-app-ac2100-hnat` 自带统计页面、`wrtbwmon` 启动脚本、
配置和 rpcd 接口。编译时只选这一个 LuCI 插件，保留配套的 `kmod-ac2100-hnat`
及 firewall4。插件继续使用 `/etc/config/wrtbwmon` 保存采集设置、设备型号与备注。
原有的两个 RPC 权限组分别对应加速管理和流量统计。分权账号可按需授予
`luci-app-ac2100-hnat` 或 `luci-app-wrtbwmon` 的读取和写入权限。
只读账号不能应用加速模式、重建防火墙、修改采集设置或清零。

- 第一次移植或使用旧版内核时，用同一份源码编译厂商固件。硬件统计需要带统计接口的
  `kmod-ac2100-hnat` 5.10.109-r6 和 debugfs。单装 IPK 无法为旧驱动补上统计接口。
- 若设备已使用本分支的配套内核，且只装有旧版加速插件，可以直接升级合并包。
- 若已安装此前移植的两个独立统计包，先备份配置，再依次移除旧前端和采集包，
  最后安装合并包。合并包声明了冲突，避免两个包同时管理同一路径。移除采集服务会
  **清空当前内存中的流量记录**，设备型号与备注由配置文件保留。以下命令假设
  已将新包放在 `/tmp`，备份文件也在 `/tmp`，重启前请另存到电脑。

```sh
cp -p /etc/config/wrtbwmon /tmp/wrtbwmon.before-merge &&
opkg remove luci-app-wrtbwmon &&
opkg remove wrtbwmon &&
opkg install /tmp/luci-app-ac2100-hnat_2.0-r1_all.ipk
```

升级时若 opkg 提示生成 `/etc/config/wrtbwmon-opkg`，原有配置仍然生效。
在「统计设置」核对开关、局域网设备、型号和备注。若浏览器仍显示旧菜单，重新登录 LuCI。

### 流量统计（实验功能）

在「网络 → 网络加速 → 统计设置」中勾选「启用统计」，确认局域网设备名
（默认 `br-lan`）后保存并应用。打开「流量统计」查看设备用量。统计和 HNAT 开关相互独立。
启停统计、清零或更换设备会清除统计并使现有硬件流表重新学习，短时间内可能影响吞吐。

#### 按设备查看

- 列表默认显示设备型号。浏览器从 LuCI 提供的主机名中提取明确的型号，例如
  `Redmi-K70-Pro` 会显示为 `Redmi K70 Pro`。主机名可由用户修改，型号仅供参考。
  只有 `iPhone` 这类名称时，页面不会推断代际。没有型号时依次使用备注和主机名。
- 点开设备，选择「设置型号和备注」即可编辑对应的 MAC，也可在「统计设置」中添加。
  手填型号优先，同款手机可分别备注为「工作手机」和「备用手机」。只修改型号或备注
  不会清零。自动识别无需新增常驻服务或上传设备信息。
- 同一 MAC 下的 IPv4 和 IPv6 流量合并为一行，速率先按地址计算再求和。同型号的
  不同设备分行显示，名称下方的 MAC 尾号可用于区分。无法匹配或存在多个 MAC 的地址
  单独列出。切换「按 IP」可核对每个地址的计数。
- 内核按 IP 计数，页面按当前 IP 与 MAC 的对应关系汇总。设备切换随机 MAC 或网卡时
  可能分成多行。DHCP 重新分配地址后，该 IP 的历史流量仍计入当前对应的设备。

#### 查看流量明细

- 顶部汇总全部地址。下载和上传的折线分别显示当前页面最近 60 秒内的速率采样，
  两条线按各自峰值缩放。硬件转发占比按 PPE 上下行字节之和除以累计流量计算。
  累计流量已包含硬件转发，不能再把两列相加。
- 列表默认按下载速率降序排列。点击表头切换排序，横条表示该行的速率占当前列表
  同方向总速率的比例。手机上可以在「实时」与「累计」之间切换。
  点开一行可查看完整 IP、MAC、主机名、活动时间和 CPU、硬件各自的上传下载量。
- 可搜索型号、备注、原主机名、IP 或 MAC。按设备显示时，搜索任一 IP 将显示整台设备。
  选择 IPv4 或 IPv6 只汇总该类型的地址。「近 1 分钟活跃」按当前行最后一次活动筛选。
  筛选只改变列表和表尾合计。**清零统计会清除所有地址的记录，包括未显示的地址。**
- 默认每 5 秒刷新，第二次采样开始显示速率。暂停自动刷新后仍可手动刷新，
  驱动会继续累计流量。刷新失败时保留上次的数据显示和更新时间，并暂停清零操作。
  显示方式、排序、速率单位和刷新间隔只记录在当前浏览器标签页的 LuCI 会话中。
- 统计保存在内存中，重启和卸载模块都会清零。本版不使用旧版的 iptables 规则、
  数据库文件或任意路径写入接口。

#### 来源与计量口径

- 参考 [padavanonly/immortalwrt-mt798x 的 LuCI 插件](https://github.com/padavanonly/immortalwrt-mt798x/tree/015af9e3f2ca773392112946abb8c46aa2bbfaa2/package/mtk/applications/luci-app-wrtbwmon)
  2.0.13（Apache-2.0）和 [wrtbwmon](https://github.com/padavanonly/immortalwrt-mt798x/tree/015af9e3f2ca773392112946abb8c46aa2bbfaa2/package/mtk/applications/wrtbwmon)
  1.2.1-r3（GPL-2.0）。原版读取 iptables 计数，MT798x 的
  [内核补丁](https://github.com/padavanonly/immortalwrt-mt798x/blob/015af9e3f2ca773392112946abb8c46aa2bbfaa2/target/linux/mediatek/patches-5.4/999-2903-mtkhnat-enhance.patch)
  会把连接跟踪中的硬件增量加入规则计数。本版沿用包名和明细、设置入口，针对
  firewall4 和 MT7621 重写采集与 rpcd 数据格式。旧版脚本、数据库和 RPC 客户端不能直接混用。
- MT7621 的 SDK HNAT 没有启用 MT798x 的逐连接 MIB。本版在绑定流表时设置
  `IB2.port_ag`，依据 [MT7621 的寄存器定义](https://github.com/hanwckf/rt-n56u/blob/23387b278a7cf728748af606760758f5d59d1451/trunk/proprietary/rt_ppe/hw_nat/frame_engine.h#L196-L199)
  和 [PpeGetAGCnt 的读取顺序](https://github.com/hanwckf/rt-n56u/blob/23387b278a7cf728748af606760758f5d59d1451/trunk/proprietary/rt_ppe/hw_nat/hwnat_ioctl.c#L216-L226)
  从 FE 基址加 `0x2000 + 16 × 组号` 读取字节低位、高位和包数。建立初值后按差值累计，
  连读时检测读清行为。寄存器行为、Wi‑Fi 出口及中继是否都能计数仍需在真机验证。
- 普通转发按通过选定 LAN 边界的 IPv4、IPv6 包计数。上传取 SNAT 前的源地址，
  下载取 DNAT 后的目的地址。桥接中继按同一网桥上已注册的 AP 客户端口识别上联。
  路由器本机收发、普通 LAN 内交换、组播和 PPE 保活副本不纳入统计。
  软件流量卸载和自定义流表可能绕过统计。CPU 取网络层长度，硬件按 FE 字节计数，
  封装、协议头和重传均可能使结果与应用传输量不同。
- 每次启用硬件引擎后，前 30 个获得独立计数组的 IP 使用第 1 到 60 组，
  每个地址的上传和下载各占一组。先到先分配，普通连接老化后不复用，以免串账。
  第 61 和 62 组汇总剩余的硬件流量。内存表最多保留 128 个 IP，超出后的普通流量
  也并入「其他」。在「全部地址」下查看溢出流量。更换加速模式时保留已采集的总数。
- 驱动在读取快照和关闭引擎时采集硬件增量。「最近活动」对硬件流量表示采样时间。
  关闭浏览器不会停止计数，长期无人采样期间如果硬件意外复位，可能损失尚未读取的增量。

#### 真机核验

1. 关闭加速后启用统计，使用一台 LAN 终端向 WAN 侧服务器进行持续上传和下载，
   确认 `cpu_up`、`cpu_down` 的方向。测试服务器应在路由器外部。
2. 在网络加速页面选择 MTK HNAT，清零统计，使用同一终端分别运行
   `iperf3 -c <WAN侧地址> -t 60` 和 `iperf3 -c <WAN侧地址> -R -t 60`。
   传输期间隔几秒读取以下数据，确认 `active` 为 1、流表已绑定、对应 IP 的
   `ppe_up` 或 `ppe_down` 持续增长。分配了组号只能说明已绑定，不能证明硬件计数有效。

   ```sh
   cat /sys/kernel/debug/ac2100_hnat/status
   cat /sys/kernel/debug/ac2100_hnat/traffic
   ubus call luci.wrtbwmon get_db_raw
   ```

3. 分别用有线、2.4 GHz、5 GHz 和无线中继测试。两个终端同时反向传输，
   核对是否串账。测试 IPv6、清零重新绑定、空闲时不增长和超过 4 GiB 的连续传输。
   如已绑定但硬件字节长期为零或出现跳变，先关闭统计并记录两次快照及对应的设备和方向。

快照首行依次是版本、采集开关、引擎状态、设备、会话号、开机毫秒数、已用和可用的
独立计数组对数。数据行依次是 IP、CPU 上传、CPU 下载、PPE 上传、PPE 下载、
首次及最近活动的开机秒数、上传组号。组号 0 表示没有专属组。
字节计数通过 RPC 传递十进制字符串，避免浏览器处理大整数时损失精度。

在仓库根目录运行以下开发测试。后端测试需要 Node.js 和带 fs、uci 模块的 ucode。
界面测试还需要本地 LuCI feed、Playwright 和 Chromium。模拟数据不能替代真机校准。

```sh
app=package/network/config/luci-app-ac2100-hnat
sh package/kernel/ac2100-hnat/tests/config.sh
node "$app/tests/rpc.js" ucode
node "$app/tests/traffic-rpc.js" ucode
AC2100_CHROMIUM=/usr/bin/chromium node "$app/tests/ui-browser.js"
# 编译厂商内核和 HNAT 模块后运行
make -s -f package/kernel/ac2100-hnat/tests/flow.mk test-flow
```

## 许可与验证边界

Padavanonly 仓库中的 MT7603E/MT7615D 源文件带有 MediaTek/Ralink 的专有许可声明，
其中限制未经授权复制、修改和分发。仓库的构建规则会下载固定版本源码，本仓库不
分发这些厂商文件，但补丁和编译产物是否可用于公开发布仍取决于你是否拥有相应
授权；这不是法律意见。HNAT 目录中的文件声明为 GPL-2.0-only。

自动化验证脚本位于 `package/network/config/ac2100-wifi/tests/`，需要
`qemu-mipsel`、`fdtget`、`node`、binutils 和 kmod 才能完整运行；厂商包测试还使用
宿主机 `sh`、`flock` 和 `cc`。`tests/ui-browser.js` 是单独的开发者测试，需要临时安装
Playwright/Chromium，不在镜像构建依赖中。它加载真实的 24.10 LuCI 表单、UCI 和 UI
模块及自定义无线页面，用内存模拟 RPC 数据，检查表单依赖、重新启用主网络和
双频名称同步。构建验证、脚本级控制和真实设备验收是不同阶段。没有目标
设备上的校准、接入、重启、升级、压力和回退记录时，不应把本分支称为已实机验证。

从完成厂商固件编译的仓库根目录运行验收脚本。默认检查输出目录中找到的两种
AC2100 机型，每个机型只允许一个升级镜像。也可传入目录和设备标识，只验收指定
机型。脚本会核对当前构建的设备树、升级包元数据、CONTROL、独立内核和包清单。

```sh
test_image=package/network/config/ac2100-wifi/tests/image.sh
bash "$test_image"
bash "$test_image" bin/targets/ramips/mt7621 xiaomi_mi-router-ac2100
bash "$test_image" bin/targets/ramips/mt7621 xiaomi_redmi-router-ac2100
```

## 本地验证记录

2026-12-29 在 OrbStack Ubuntu 上，以提交 `08d55c3f1` 为代码基线，在两个独立
干净工作树中分别执行 `make defconfig && make -j8`，两份构建均成功：

- `configs/ac2100-stock.config`：清单含 `kmod-mt7603`、`kmod-mt7615e`、
  `wpad-openssl` 和 `luci`；`ac2100-*` 包为零，rootfs 中不存在
  `/etc/firewall4.d/pre/10-ac2100-hnat`。内核中 `CONFIG_AC2100_WEXT` 和
  `CONFIG_AC2100_SDK_HNAT` 均为未设置，1100 MHz 超频代码仍在生成的
  `clk-mt7621.c` 中。stock sysupgrade SHA-256 为
  `fbae106690e6f3d2ec50f0d53090b5d98c595d71b6b5293cb1d14f4b780f072a`。
- `configs/ac2100-vendor.config`：清单含两个厂商无线模块、`kmod-ac2100-hnat`、
  `ac2100-wifi`、`ac2100-bndstrg` 和 LuCI，不含
  `kmod-mt76*`、`wpad*`、`hostapd` 或 `wpa-supplicant`；厂商版 sysupgrade
  SHA-256 为
  `c7f278b6cd5206071bbb1d3f9994891ee85f86980d8f6f8d32a0afbab8880876`。
- 干净厂商构建上的 `package/network/config/ac2100-wifi/tests/image.sh` 通过，
  在原有 sysupgrade 解包、DTB/HNAT、模块 ABI/符号依赖、默认配置、合成升级场景、
  profile/reload、菜单和 HNAT QEMU 流表测试之外，还运行并通过了：
  HNAT 服务状态机及经真实 `rc.common` 的 `reconcile` 分发、firewall4 钩子顺序和
  失败中止、IRQ 亲和性设置/恢复/用户值保护、首次配置 0600 权限、live 更新
  命令与重载失败回滚、两频段 BTM 响应解析，以及 LuCI 依赖 ID 静态测试。
- `tests/ui-browser.js` 在 Playwright 驱动的无头 Chromium 中加载真实 24.10
  `luci.js`、`cbi.js`、`form.js` 和自定义页面，并用 UCI/RPC/UI 桩调用真实的
  `cbid()`/`transformDepList()`，所有依赖目标都存在；该测试没有使用真实
  rpcd/ubus，也没有做页面视觉和完整交互验证。
- MT7603E 以 `-Werror=unused-result` 编译通过；干净构建日志中没有
  `copy_from_user`、`copy_to_user` 或 `kstrtol` 的忽略返回值警告。
- 两个 artifacts 目录都保留官方 `sha256sums` 涉及的全部文件，目录内
  `sha256sum -c sha256sums` 全部通过；构建/测试日志另有 `logs.sha256`。

上述 hash 只对应本次本地构建，重新构建会变化。尚未完成的部分：没有连接真实的
小米 AC2100，因此尚未验证射频校准与发射、AP/STA 实际关联、真实 rpcd/ubus 下的
LuCI 页面交互、HNAT 在真实 PPE 上的激活/去激活与吞吐、DSA 标签和 LAN→Wi‑Fi
行为、连续启停内存行为、实机超频稳定性和 sysupgrade 回退。
红米 AC2100 也未实机测试。
