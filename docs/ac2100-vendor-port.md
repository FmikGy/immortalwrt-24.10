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
  启用，运行时由独立的 UCI 开关控制是否加载。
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
- HNAT 的 UCI 配置初始为关闭。启动脚本发现
  `firewall.@defaults[0].flow_offloading` 或 `flow_offloading_hw` 为 1 时会拒绝
  加载，避免两个流卸载引擎同时处理流量。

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
启动流表引擎。关闭引擎：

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
`qemu-mipsel`、`fdtget`、`node`、binutils 和 kmod 才能完整运行。构建验证与实际
无线/转发/性能验收是不同阶段；没有目标设备上的校准、接入、重启、升级、压力和
回退记录时，不应把本分支称为已实机验证。

## 本地验证记录

2026-12-29 在 OrbStack Ubuntu 上完成了以下构建验证：

- `configs/ac2100-stock.config` 构建出原版镜像；清单含 `kmod-mt7603`、
  `kmod-mt7615e`、`wpad-openssl` 和 `luci`，不含任何 `ac2100-*` 包。内核中
  `CONFIG_AC2100_WEXT` 和 `CONFIG_AC2100_SDK_HNAT` 均为未设置，1100 MHz 超频
  代码仍在生成的 `clk-mt7621.c` 中。
- `configs/ac2100-vendor.config` 构建出厂商版镜像；清单包含两个厂商无线模块、
  `kmod-ac2100-hnat`、`ac2100-wifi`、`ac2100-bndstrg` 和 LuCI，不含
  `kmod-mt76*`、`wpad*`、`hostapd` 或 `wpa-supplicant`。
- `package/network/config/ac2100-wifi/tests/image.sh` 在厂商镜像上通过，包含
  sysupgrade 解包、DTB/HNAT 节点、模块 ABI/符号依赖、默认配置、升级场景、
  profile/reload 参数与 HNAT QEMU 单元测试。
- `tests/menu.js` 和 `tests/profile.js`、`tests/reload.js` 在目标架构 ucode
  运行时下通过（profile 和 reload 为直接调用）。
- 本次厂商版 sysupgrade 镜像的 SHA-256 为
  `df8259cb1c8f59a2d5b2501380e4e3efefad7ae15bd9e04bcc1a9fb2cbb0f7b8`；
  该值只对应上述本地构建，重新构建会变化。

尚未完成的部分：没有连接真实的小米 AC2100，因此尚未验证射频校准与发射、
AP/STA 实际关联、LuCI 浏览器交互、HNAT 在真实 PPE 上的激活/去激活与吞吐、
连续启停内存行为、实机超频稳定性和 sysupgrade 回退。红米 AC2100 也未实机测试。
