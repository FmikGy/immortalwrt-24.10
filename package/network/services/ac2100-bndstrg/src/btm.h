/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef AC2100_BNDSTRG_BTM_H
#define AC2100_BNDSTRG_BTM_H

#include <stdbool.h>
#include <string.h>

#include "driver.h"

enum btm_parse_result {
	BTM_PARSE_INVALID = -1,
	BTM_PARSE_OTHER = 0,
	BTM_PARSE_OK,
};

struct btm_parse_response {
	uint8_t addr[6];
	uint8_t dialog_token;
	uint8_t status;
	bool timeout;
};

/*
 * Both drivers pass the IEEE response starting at DialogToken when WAPP is
 * disabled: DialogToken, StatusCode, ...  A single byte is the timeout
 * notification.  The two drivers differ only in the event length prefix.
 */
static inline enum btm_parse_result
btm_parse_response(uint8_t band, const uint8_t *buf, size_t len,
		   uint32_t ifindex, struct btm_parse_response *result)
{
	const struct btm_response *rsp;
	uint32_t size = 0;
	size_t header = band == BAND_2G ? 2 : 5;

	if (len < header || buf[0] != BTM_RESPONSE)
		return BTM_PARSE_OTHER;
	memcpy(&size, buf + 1, header - 1);
	if (size != len - header || size <= sizeof(*rsp))
		return BTM_PARSE_INVALID;

	rsp = (const void *)(buf + header);
	if (rsp->ifindex != ifindex || rsp->length != size - sizeof(*rsp))
		return BTM_PARSE_INVALID;
	if (rsp->length == 1) {
		memcpy(result->addr, rsp->addr, sizeof(result->addr));
		result->dialog_token = rsp->payload[0];
		result->status = 0;
		result->timeout = true;
		return BTM_PARSE_OK;
	}
	if (rsp->length < 3)
		return BTM_PARSE_INVALID;

	memcpy(result->addr, rsp->addr, sizeof(result->addr));
	result->dialog_token = rsp->payload[0];
	result->status = rsp->payload[1];
	result->timeout = false;
	return BTM_PARSE_OK;
}

#endif
