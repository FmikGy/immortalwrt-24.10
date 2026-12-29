// SPDX-License-Identifier: GPL-2.0-only
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "../src/btm.h"

#define IFINDEX 7U

static const uint8_t addr[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x55 };

static size_t make_response(uint8_t band, uint8_t event, const uint8_t *payload,
			    size_t payload_len, uint8_t *buf, size_t cap,
			    uint32_t ifindex, uint32_t declared_size,
			    uint32_t declared_length)
{
	size_t header = band == BAND_2G ? 2 : 5;
	uint32_t size = sizeof(struct btm_response) + payload_len;
	uint32_t length = payload_len;

	assert(header + size <= cap);
	memset(buf, 0, header + size);
	buf[0] = event;
	if (declared_size == UINT32_MAX)
		declared_size = size;
	if (declared_length == UINT32_MAX)
		declared_length = length;
	if (band == BAND_2G) {
		assert(declared_size <= UINT8_MAX);
		buf[1] = declared_size;
	}
	else {
		uint32_t raw = declared_size;

		memcpy(buf + 1, &raw, sizeof(raw));
	}
	memcpy(buf + header, &ifindex, sizeof(ifindex));
	memcpy(buf + header + 4, addr, sizeof(addr));
	memcpy(buf + header + 10, &declared_length, sizeof(declared_length));
	memcpy(buf + header + 14, payload, payload_len);
	return header + size;
}

int main(void)
{
	uint8_t buf[128], payload[4];
	struct btm_parse_response result;
	size_t len;
	const uint8_t bands[] = { BAND_2G, BAND_5G };

	for (size_t i = 0; i < sizeof(bands); i++) {
		uint8_t band = bands[i];

		memset(&result, 0, sizeof(result));
		payload[0] = 0x7b; payload[1] = 0; payload[2] = 0;
		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_OK);
		assert(!result.timeout && result.dialog_token == 0x7b && result.status == 0);
		assert(!memcmp(result.addr, addr, sizeof(addr)));

		payload[1] = 1;
		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_OK);
		assert(!result.timeout && result.dialog_token == 0x7b && result.status == 1);

		payload[0] = 0x7b;
		len = make_response(band, BTM_RESPONSE, payload, 1, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_OK);
		assert(result.timeout);

		payload[0] = 0x7b; payload[1] = 0;
		len = make_response(band, BTM_RESPONSE, payload, 2, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_INVALID);

		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX + 1, &result) == BTM_PARSE_INVALID);

		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, 20, UINT32_MAX);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_INVALID);

		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, 4);
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_INVALID);

		len = make_response(band, BTM_RESPONSE, payload, 3, buf,
				    sizeof(buf), IFINDEX, UINT32_MAX, UINT32_MAX);
		assert(btm_parse_response(band, buf, len - 1, IFINDEX, &result) == BTM_PARSE_INVALID);

		buf[0] = 0xff;
		assert(btm_parse_response(band, buf, len, IFINDEX, &result) == BTM_PARSE_OTHER);
		assert(btm_parse_response(band, buf, 1, IFINDEX, &result) == BTM_PARSE_OTHER);
	}

	puts("btm parser tests passed");
	return 0;
}
