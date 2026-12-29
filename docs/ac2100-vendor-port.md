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
- `kmod-ac2100-hnat`：SDK HNAT 流表引擎。内核中通过 `CONFIG_AC2100_SDK_HNAT`
  启用，运行时由独立的 UCI 开关控制是否激活。包内还安装 firewall4 的前置钩子
  `/etc/firewall4.d/pre/10-ac2100-hnat`。
- `ac2100-wifi`：netifd 无线驱动脚本、UCI 配置生成、状态后端和定制 LuCI
  无线页面。补丁以镜像根文件系统覆盖层方式安装，不修改上游 LuCI 源文件。
- `ac2100-bndstrg`：802.11k/v 双频引导服务，依赖驱动返回的信号和终端状态。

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

## 默认状态和安全行为

- 首次出现 `/etc/config/wireless` 时，两个频段均为关闭状态，生成的默认 AP 使用
  WPA2-PSK/AES 和随机密钥，不会自动建立开放无线网络。通过有线 LuCI 启用无线
  并修改名称、密钥和信道后才能使用。配置权限为 0600。
- 从原版 `mt76` 镜像保留配置切换到厂商版时，原有 `radio0` 等配置不会被删除；
  新的 `ac2100_*` 频段以关闭状态建立，需要在自定义无线页面重新配置。厂商版之间
  的保留配置升级会保留已启用的配置。
- 双频引导默认关闭。页面只在两个频段都启用、主网络设置兼容时才允许开启。
- 5 GHz 的“中断亲和性优化”可由 `wireless.ac2100_5g.irq_affinity=1` 或页面开关
  启用，默认关闭。只在允许 CPU 为 `0-3` 且当前有效亲和性为 CPU0 时，把 5 GHz
  中断移到 CPU3；记录原值，关闭选项或停止无线时只还原仍由本功能设置的亲和性。
- HNAT 的 UCI 配置初始为关闭。**只要厂商内核的 `CONFIG_AC2100_SDK_HNAT` 生效，
  `mtk_eth_soc` 就会在 probe 时关闭原生 PPE/TC 硬件卸载和硬件 DSA 去标签；运行时
  关闭 HNAT 不会回退到原生硬件卸载。**这是避免两个流卸载引擎及两种 DSA 处理方式
  冲突的有意取舍。默认情况下需要 HNAT 才能使用硬件转发，否则转发走 CPU 软件路径；
  当前 firewall4 默认配置中的 `flow_offloading=1` 在这时只是软件流卸载，
  `flow_offloading_hw=1` 也不会得到已禁用的原生 PPE。
- firewall4 在取得锁、完成状态检查之后，应用新规则集之前执行
  `/etc/firewall4.d/pre/` 中可执行的钩子，并传入 `start` 或 `reload`。HNAT 钩子
  调用 `/etc/init.d/ac2100-hnat reconcile`：如果新配置打开了
  `firewall.@defaults[0].flow_offloading` 或 `flow_offloading_hw`，会在应用 firewall
  规则前禁用 HNAT；无法写入 sysfs 时钩子返回失败，firewall4 中止本次应用并保留
  旧规则集。所有会应用规则集的入口（init、hotplug 的 `fw4 -q reload` 和直接调用
  `fw4 start/reload/restart`）都会经过这个钩子。
- HNAT 启动时同时检查 firewall UCI 和 `nft list flowtables` 的实际结果，因此即使
  UCI 已改成关闭、旧 firewall 流表仍然存在，也不会启用 HNAT。关闭 firewall 流卸载
  不会自动启用 HNAT，需要显式 reload HNAT 服务。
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

无线模块会引用 HNAT 的导出符号，内核可能因模块依赖自动加载 `mtkhnat`。此时模块保持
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

## 许可与验证边界

Padavanonly 仓库中的 MT7603E/MT7615D 源文件带有 MediaTek/Ralink 的专有许可声明，
其中限制未经授权复制、修改和分发。仓库的构建规则会下载固定版本源码，本仓库不
分发这些厂商文件，但补丁和编译产物是否可用于公开发布仍取决于你是否拥有相应
授权；这不是法律意见。HNAT 目录中的文件声明为 GPL-2.0-only。

自动化验证脚本位于 `package/network/config/ac2100-wifi/tests/`，需要
`qemu-mipsel`、`fdtget`、`node`、binutils 和 kmod 才能完整运行；厂商包测试还使用
宿主机 `sh`、`flock` 和 `cc`。`tests/ui-browser.js` 是单独的开发者测试，需要临时安装
Playwright/Chromium，不在镜像构建依赖中。它加载真实的 24.10 `form.js`、`luci.js`、
`cbi.js` 和自定义无线页面，用内存中的 UCI/RPC/UI 桩检查实际依赖 ID；没有连接真实
路由器或真实 rpcd/ubus。构建验证、脚本级控制和真实设备验收是不同阶段；没有目标
设备上的校准、接入、重启、升级、压力和回退记录时，不应把本分支称为已实机验证。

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
