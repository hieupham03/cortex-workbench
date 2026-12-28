"""Unit and API tests for Phase 2: CMSIS-SVD Parser, derivedFrom Inheritance & C Codegen.

NOTE (per AGENTS.md): Uses a minimal *synthetic* CMSIS-SVD XML fixture covering
peripheral derivedFrom inheritance, chained inheritance, enumeratedValues,
all 3 CMSIS-SVD bitfield position formats, IRQ extraction, and C bitmask codegen.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.codegen import generate_c_bitmask_code
from app.core.svd_parser import SvdValidationError, parse_svd_bytes, search_svd_device
from app.main import app
from app.schemas.svd import CodegenRequest, ModifiedFieldInput

SYNTHETIC_MINI_SVD = b"""<?xml version="1.0" encoding="utf-8"?>
<device schemaVersion="1.1">
  <name>STM32F4_MINI_SYNTHETIC</name>
  <description>Minimal synthetic SVD fixture for unit tests</description>
  <size>32</size>
  <access>read-write</access>
  <resetValue>0x00000000</resetValue>
  <peripherals>
    <peripheral>
      <name>GPIOA</name>
      <description>GPIO Port A</description>
      <groupName>GPIO</groupName>
      <baseAddress>0x40020000</baseAddress>
      <interrupt>
        <name>EXTI0</name>
        <description>EXTI Line0 interrupt</description>
        <value>6</value>
      </interrupt>
      <registers>
        <register>
          <name>MODER</name>
          <description>GPIO port mode register</description>
          <addressOffset>0x00</addressOffset>
          <size>32</size>
          <resetValue>0xA8000000</resetValue>
          <access>read-write</access>
          <fields>
            <field>
              <name>MODER5</name>
              <description>Port x configuration bits (y = 5)</description>
              <bitOffset>10</bitOffset>
              <bitWidth>2</bitWidth>
              <enumeratedValues>
                <name>MODE_ENUM</name>
                <enumeratedValue>
                  <name>Input</name>
                  <description>Input (reset state)</description>
                  <value>0</value>
                </enumeratedValue>
                <enumeratedValue>
                  <name>Output</name>
                  <description>General purpose output mode</description>
                  <value>1</value>
                </enumeratedValue>
                <enumeratedValue>
                  <name>Alternate</name>
                  <description>Alternate function mode</description>
                  <value>#10</value>
                </enumeratedValue>
              </enumeratedValues>
            </field>
            <field>
              <name>MODER3</name>
              <description>Pin 3 mode using bitRange</description>
              <bitRange>[7:6]</bitRange>
              <enumeratedValues derivedFrom="MODE_ENUM" />
            </field>
            <field>
              <name>MODER2</name>
              <description>Pin 2 mode using lsb/msb</description>
              <lsb>4</lsb>
              <msb>5</msb>
            </field>
          </fields>
        </register>
        <register>
          <name>ODR</name>
          <description>GPIO port output data register</description>
          <addressOffset>0x14</addressOffset>
          <resetValue>0x00000000</resetValue>
          <fields>
            <field>
              <name>ODR5</name>
              <description>Output bit 5</description>
              <bitOffset>5</bitOffset>
              <bitWidth>1</bitWidth>
            </field>
          </fields>
        </register>
      </registers>
    </peripheral>

    <peripheral derivedFrom="GPIOA">
      <name>GPIOB</name>
      <description>GPIO Port B</description>
      <baseAddress>0x40020400</baseAddress>
      <interrupt>
        <name>EXTI1</name>
        <description>EXTI Line1 interrupt</description>
        <value>7</value>
      </interrupt>
    </peripheral>

    <peripheral derivedFrom="GPIOB">
      <name>GPIOC</name>
      <baseAddress>0x40020800</baseAddress>
    </peripheral>

    <peripheral>
      <name>USART2</name>
      <description>USART2 controller</description>
      <groupName>USART</groupName>
      <baseAddress>0x40004400</baseAddress>
      <interrupt>
        <name>USART2</name>
        <description>USART2 global interrupt</description>
        <value>38</value>
      </interrupt>
      <registers>
        <register>
          <name>CR1</name>
          <description>Control register 1</description>
          <addressOffset>0x0C</addressOffset>
          <resetValue>0x00000000</resetValue>
          <fields>
            <field>
              <name>UE</name>
              <description>USART enable</description>
              <bitOffset>13</bitOffset>
              <bitWidth>1</bitWidth>
            </field>
          </fields>
        </register>
      </registers>
    </peripheral>
  </peripherals>
</device>
"""


def test_svd_derived_from_deep_copy_and_interrupt_isolation() -> None:
    """Verify derivedFrom deep-copies registers, recalculates addresses, and isolates IRQs."""
    device = parse_svd_bytes(SYNTHETIC_MINI_SVD)

    assert device.device_name == "STM32F4_MINI_SYNTHETIC"
    assert set(device.peripherals.keys()) == {"GPIOA", "GPIOB", "GPIOC", "USART2"}

    gpioa = device.peripherals["GPIOA"]
    gpiob = device.peripherals["GPIOB"]
    gpioc = device.peripherals["GPIOC"]

    # Base addresses & derivation metadata
    assert gpioa.derived_from is None
    assert gpiob.derived_from == "GPIOA"
    assert gpiob.base_address == "0x40020400"
    assert gpioc.derived_from == "GPIOB"
    assert gpioc.base_address == "0x40020800"

    # Deep-copied registers with recalculated absolute addresses
    a_regs = {r.name: r for r in gpioa.registers}
    b_regs = {r.name: r for r in gpiob.registers}
    c_regs = {r.name: r for r in gpioc.registers}

    assert a_regs["MODER"].absolute_address == "0x40020000"
    assert b_regs["MODER"].absolute_address == "0x40020400"
    assert c_regs["MODER"].absolute_address == "0x40020800"
    assert a_regs["ODR"].absolute_address == "0x40020014"
    assert b_regs["ODR"].absolute_address == "0x40020414"
    assert c_regs["ODR"].absolute_address == "0x40020814"

    # Deep copy check: registers are distinct objects
    assert a_regs["MODER"] is not b_regs["MODER"]
    assert b_regs["MODER"].reset_value == "0xA8000000"
    assert b_regs["MODER"].access == "read-write"

    # Bitfield formats (bitOffset/bitWidth, bitRange, lsb/msb) + enumeratedValues
    b_fields = {f.name: f for f in b_regs["MODER"].fields}
    assert (b_fields["MODER5"].bit_offset, b_fields["MODER5"].bit_width) == (10, 2)
    assert (b_fields["MODER3"].bit_offset, b_fields["MODER3"].bit_width) == (6, 2)
    assert (b_fields["MODER2"].bit_offset, b_fields["MODER2"].bit_width) == (4, 2)

    enum_map = {e.name: e.value for e in b_fields["MODER5"].enums}
    assert enum_map == {"Input": 0, "Output": 1, "Alternate": 2}
    # derivedFrom on <enumeratedValues>
    assert [e.name for e in b_fields["MODER3"].enums] == ["Input", "Output", "Alternate"]

    # Interrupt isolation: GPIOB has EXTI1 (not EXTI0), GPIOC has none
    assert [(i.name, i.value) for i in gpioa.interrupts] == [("EXTI0", 6)]
    assert [(i.name, i.value) for i in gpiob.interrupts] == [("EXTI1", 7)]
    assert gpioc.interrupts == []
    assert [(i.name, i.value) for i in device.interrupts] == [
        ("EXTI0", 6),
        ("EXTI1", 7),
        ("USART2", 38),
    ]


def test_svd_search_across_base_and_derived_peripherals() -> None:
    """Global search must return matches in both base and derivedFrom peripherals."""
    device = parse_svd_bytes(SYNTHETIC_MINI_SVD)
    matches = search_svd_device(device, "MODER5")
    periphs = {m.peripheral for m in matches}
    assert periphs == {"GPIOA", "GPIOB", "GPIOC"}
    assert all(m.match_type == "field" and m.field == "MODER5" and m.bit_range == "[11:10]" for m in matches)


def test_codegen_bare_metal_c_bitmask() -> None:
    """Verify read-modify-write C codegen masks, values, and inline comments."""
    req = CodegenRequest(
        peripheral="GPIOA",
        register="MODER",
        value_hex="0xA8000440",
        modified_fields=[
            ModifiedFieldInput(name="MODER5", bit_offset=10, bit_width=2, value=1, enum_name="Output"),
            ModifiedFieldInput(name="MODER3", bit_offset=6, bit_width=2, value=1, enum_name="Output"),
        ],
    )
    res = generate_c_bitmask_code(req)
    # Clear mask = (0b11 << 10) | (0b11 << 6) = 0xC00 | 0xC0 = 0x00000CC0
    # Set value  = (0b01 << 10) | (0b01 << 6) = 0x400 | 0x40 = 0x00000440
    assert res.clear_mask_hex == "0x00000CC0"
    assert res.set_value_hex == "0x00000440"
    assert "GPIOA->MODER = (GPIOA->MODER & ~0x00000CC0UL) | 0x00000440UL;" in res.c_code
    assert "MODER5 [11:10] = 0x1 (Output)" in res.c_code
    assert "MODER3 [7:6] = 0x1 (Output)" in res.c_code

    # Pure bit-clear case uses &= ~MASK
    clear_req = CodegenRequest(
        peripheral="USART2",
        register="CR1",
        value_hex="0x00000000",
        modified_fields=[ModifiedFieldInput(name="UE", bit_offset=13, bit_width=1, value=0)],
    )
    clear_res = generate_c_bitmask_code(clear_req)
    assert "USART2->CR1 &= ~0x00002000UL;" in clear_res.c_code


def test_svd_validation_errors() -> None:
    """Invalid XML, non-<device> root, and circular derivedFrom raise SvdValidationError."""
    with pytest.raises(SvdValidationError, match="Invalid XML"):
        parse_svd_bytes(b"<device><broken>")

    with pytest.raises(SvdValidationError, match="Invalid SVD root element"):
        parse_svd_bytes(b"<notdevice><name>X</name></notdevice>")

    circular_svd = b"""<device><name>BAD</name><peripherals>
      <peripheral derivedFrom="B"><name>A</name><baseAddress>0x40000000</baseAddress></peripheral>
      <peripheral derivedFrom="A"><name>B</name><baseAddress>0x40000400</baseAddress></peripheral>
    </peripherals></device>"""
    with pytest.raises(SvdValidationError, match="Circular derivedFrom"):
        parse_svd_bytes(circular_svd)


def test_fastapi_svd_endpoints_phase2() -> None:
    """Verify HTTP routes for /api/v1/svd/upload, /peripherals/{name}, /search, /codegen."""
    client = TestClient(app)

    # 1. Upload valid synthetic SVD
    up_res = client.post(
        "/api/v1/svd/upload",
        files={"file": ("synthetic_mini.svd", SYNTHETIC_MINI_SVD, "application/xml")},
    )
    assert up_res.status_code == 200
    up_body = up_res.json()
    svd_id = up_body["svd_id"]
    assert len(svd_id) == 8
    assert up_body["device_name"] == "STM32F4_MINI_SYNTHETIC"
    assert up_body["interrupt_count"] == 3

    # 2. Fetch derived peripheral GPIOB (verify SPEC.md §4.3 contract)
    p_res = client.get(f"/api/v1/svd/{svd_id}/peripherals/GPIOB")
    assert p_res.status_code == 200
    p_body = p_res.json()
    assert p_body["peripheral"] == "GPIOB"
    assert p_body["base_address"] == "0x40020400"
    assert p_body["derived_from"] == "GPIOA"
    assert p_body["registers"][0]["name"] == "MODER"
    assert p_body["registers"][0]["absolute_address"] == "0x40020400"

    # 3. Search across chip
    s_res = client.get(f"/api/v1/svd/{svd_id}/search", params={"q": "MODER5"})
    assert s_res.status_code == 200
    s_body = s_res.json()
    assert s_body["total_matches"] == 3

    # 4. C Codegen endpoint
    cg_res = client.post(
        "/api/v1/svd/codegen",
        json={
            "peripheral": "GPIOA",
            "register": "MODER",
            "value_hex": "0xA8000400",
            "modified_fields": [
                {"name": "MODER5", "bit_offset": 10, "bit_width": 2, "value": 1, "enum_name": "Output"}
            ],
        },
    )
    assert cg_res.status_code == 200
    assert "GPIOA->MODER = (GPIOA->MODER & ~0x00000C00UL) | 0x00000400UL;" in cg_res.json()["c_code"]

    # 5. Error handling: bad root tag -> HTTP 400; missing peripheral -> HTTP 404
    bad_xml = client.post(
        "/api/v1/svd/upload",
        files={"file": ("bad.svd", b"<html><body>nope</body></html>", "application/xml")},
    )
    assert bad_xml.status_code == 400

    missing_p = client.get(f"/api/v1/svd/{svd_id}/peripherals/NONEXISTENT")
    assert missing_p.status_code == 404


def test_svd_cluster_and_dim_register_arrays() -> None:
    """Verify real-world vendor CMSIS-SVD <cluster> nesting and <dim>/<dimIncrement> expansion."""
    cluster_svd = b"""<?xml version="1.0" encoding="utf-8"?>
<device schemaVersion="1.1">
  <name>STM32_CLUSTER_SYNTHETIC</name>
  <peripherals>
    <peripheral>
      <name>DMA1</name>
      <baseAddress>0x40026000</baseAddress>
      <registers>
        <register>
          <name>ISR%s</name>
          <description>Interrupt status register</description>
          <addressOffset>0x00</addressOffset>
          <dim>2</dim>
          <dimIncrement>0x04</dimIncrement>
          <dimIndex>L,H</dimIndex>
        </register>
        <cluster>
          <name>STREAM%s</name>
          <addressOffset>0x10</addressOffset>
          <dim>2</dim>
          <dimIncrement>0x18</dimIncrement>
          <register>
            <name>CR</name>
            <description>Stream control register</description>
            <addressOffset>0x00</addressOffset>
            <fields>
              <field><name>EN</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth></field>
            </fields>
          </register>
          <register>
            <name>NDTR</name>
            <description>Number of data register</description>
            <addressOffset>0x04</addressOffset>
          </register>
        </cluster>
      </registers>
    </peripheral>
  </peripherals>
</device>
"""
    device = parse_svd_bytes(cluster_svd)
    dma_regs = {r.name: r for r in device.peripherals["DMA1"].registers}

    # Expanded <dim> registers with custom dimIndex "L,H"
    assert dma_regs["ISRL"].absolute_address == "0x40026000"
    assert dma_regs["ISRH"].absolute_address == "0x40026004"

    # Expanded <cluster> registers with accumulated offsets
    assert dma_regs["STREAM0_CR"].absolute_address == "0x40026010"
    assert dma_regs["STREAM0_NDTR"].absolute_address == "0x40026014"
    assert dma_regs["STREAM1_CR"].absolute_address == "0x40026028"
    assert dma_regs["STREAM1_NDTR"].absolute_address == "0x4002602C"
    assert dma_regs["STREAM1_CR"].fields[0].name == "EN"

