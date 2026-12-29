# SPDX-License-Identifier: GPL-2.0-only
TOPDIR := $(CURDIR)
include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

TEST_DIR := $(TOPDIR)/package/kernel/ac2100-hnat/tests
TEST_OUT := $(TOPDIR)/build_dir/ac2100/flow-test
HNAT_DIR := $(wildcard $(KERNEL_BUILD_DIR)/ac2100-hnat-*)

.PHONY: test-flow
test-flow:
	test -f "$(HNAT_DIR)/hnat.h"
	rm -rf "$(TEST_OUT)"
	mkdir -p "$(TEST_OUT)"
	$(CP) "$(TEST_DIR)/flow_test.c" "$(TEST_DIR)/Kbuild" "$(TEST_OUT)/"
	$(KERNEL_MAKE) M="$(TEST_OUT)" AC2100_DIR="$(HNAT_DIR)" \
		AC2100_INCDIR="$(INCLUDE_DIR)" flow_test.o
	$(TARGET_CC) -static "$(TEST_OUT)/flow_test.o" -o "$(TEST_OUT)/flow_test"
	qemu-mipsel "$(TEST_OUT)/flow_test"
