"""CMSIS-SVD XML parser using Python stdlib xml.etree.ElementTree.

Hard embedded invariants enforced:
- Validates XML structure and <device> root element.
- Resolves derivedFrom on <peripheral> (including chained and out-of-order derivation)
  by deep-copying registers before overriding baseAddress and <interrupt>.
- Preserves resetValue, access, fields (bitOffset/bitWidth, bitRange, lsb/msb),
  enumeratedValues, and extracts all <interrupt> definitions for Phase 3 Vector Auditing.
"""

from __future__ import annotations

import copy
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass

from app.schemas.svd import (
    SvdEnumValue,
    SvdField,
    SvdInterrupt,
    SvdPeripheralDetailResponse,
    SvdPeripheralSummary,
    SvdRegister,
    SvdSearchMatch,
)

_BIT_RANGE_RE = re.compile(r"^\[\s*(\d+)\s*:\s*(\d+)\s*\]$")


class SvdValidationError(ValueError):
    """Raised when an uploaded file is not a valid CMSIS-SVD XML document."""


@dataclass
class ParsedSvdDevice:
    """In-memory representation of a parsed CMSIS-SVD device."""

    device_name: str
    description: str
    peripherals: dict[str, SvdPeripheralDetailResponse]
    peripheral_order: list[str]
    peripheral_groups: dict[str, str | None]
    interrupts: list[SvdInterrupt]

    def to_summaries(self) -> list[SvdPeripheralSummary]:
        summaries: list[SvdPeripheralSummary] = []
        for pname in self.peripheral_order:
            detail = self.peripherals[pname]
            summaries.append(
                SvdPeripheralSummary(
                    name=detail.peripheral,
                    base_address=detail.base_address,
                    derived_from=detail.derived_from,
                    group_name=self.peripheral_groups.get(pname),
                    description=detail.description,
                    register_count=len(detail.registers),
                    interrupt_count=len(detail.interrupts),
                )
            )
        return summaries


def _strip_ns(tag: str) -> str:
    """Strip optional XML namespace prefix '{uri}tag' -> 'tag'."""
    if "}" in tag:
        return tag.split("}", 1)[1]
    return tag


def _find_child(elem: ET.Element, tag_name: str) -> ET.Element | None:
    """Find direct child matching tag_name ignoring XML namespaces."""
    for child in elem:
        if _strip_ns(child.tag) == tag_name:
            return child
    return None


def _iter_children(elem: ET.Element, tag_name: str) -> list[ET.Element]:
    """Return all direct children matching tag_name ignoring XML namespaces."""
    return [child for child in elem if _strip_ns(child.tag) == tag_name]


def _clean_text(elem: ET.Element | None, default: str = "") -> str:
    if elem is None or elem.text is None:
        return default
    return " ".join(elem.text.split())


def _parse_svd_int(raw: str | None, default: int | None = None) -> int:
    """Parse CMSIS-SVD integer formats: hex (0x...), binary (#0101 / 0b...), decimal."""
    if raw is None:
        if default is not None:
            return default
        raise SvdValidationError("Missing required integer value in SVD.")

    cleaned = raw.strip().replace("_", "")
    if not cleaned:
        if default is not None:
            return default
        raise SvdValidationError("Empty integer value in SVD.")

    lower = cleaned.lower()
    if lower.startswith("0x"):
        return int(lower, 16)
    if lower.startswith("0b"):
        return int(lower, 2)
    if lower.startswith("#"):
        # CMSIS-SVD binary notation (e.g. #0101 or #0x1 -> treat x as 0 for base value)
        bits = lower[1:].replace("x", "0")
        return int(bits, 2)
    return int(lower, 10)


def _format_hex(value: int, min_digits: int = 8) -> str:
    return f"0x{value:0{min_digits}X}"


def _format_offset(value: int) -> str:
    return f"0x{value:02X}"


def _parse_enumerated_values(
    field_elem: ET.Element,
    enum_registry: dict[str, list[SvdEnumValue]],
) -> list[SvdEnumValue]:
    """Parse <enumeratedValues> inside a <field>, supporting derivedFrom lookup."""
    enum_blocks = _iter_children(field_elem, "enumeratedValues")
    if not enum_blocks:
        return []

    block = enum_blocks[0]
    derived = block.attrib.get("derivedFrom")
    if derived and derived in enum_registry:
        return copy.deepcopy(enum_registry[derived])

    enums: list[SvdEnumValue] = []
    for ev in _iter_children(block, "enumeratedValue"):
        val_text = _clean_text(_find_child(ev, "value"))
        if not val_text:
            continue
        # Skip CMSIS-SVD wildcard / isDefault entries without concrete numeric values
        if "x" in val_text.lower() and not val_text.lower().startswith("0x"):
            continue
        try:
            val_int = _parse_svd_int(val_text)
        except ValueError:
            continue

        ev_name = _clean_text(_find_child(ev, "name")) or f"VAL_{val_int}"
        ev_desc = _clean_text(_find_child(ev, "description"))
        enums.append(SvdEnumValue(value=val_int, name=ev_name, description=ev_desc))

    enums.sort(key=lambda e: e.value)

    block_name = _clean_text(_find_child(block, "name"))
    if block_name and enums:
        enum_registry[block_name] = copy.deepcopy(enums)

    return enums


def _parse_bit_position(field_elem: ET.Element) -> tuple[int, int]:
    """Parse bit_offset and bit_width from any of the 3 CMSIS-SVD field formats."""
    bit_offset_el = _find_child(field_elem, "bitOffset")
    bit_width_el = _find_child(field_elem, "bitWidth")
    if bit_offset_el is not None and bit_width_el is not None:
        return _parse_svd_int(_clean_text(bit_offset_el)), _parse_svd_int(_clean_text(bit_width_el))

    bit_range_el = _find_child(field_elem, "bitRange")
    if bit_range_el is not None:
        m = _BIT_RANGE_RE.match(_clean_text(bit_range_el))
        if m:
            msb = int(m.group(1))
            lsb = int(m.group(2))
            if msb < lsb:
                msb, lsb = lsb, msb
            return lsb, (msb - lsb + 1)

    lsb_el = _find_child(field_elem, "lsb")
    msb_el = _find_child(field_elem, "msb")
    if lsb_el is not None and msb_el is not None:
        lsb = _parse_svd_int(_clean_text(lsb_el))
        msb = _parse_svd_int(_clean_text(msb_el))
        if msb < lsb:
            msb, lsb = lsb, msb
        return lsb, (msb - lsb + 1)

    raise SvdValidationError(
        f"Field '{_clean_text(_find_child(field_elem, 'name'), '<unnamed>')}' "
        "is missing valid bitOffset/bitWidth, bitRange, or lsb/msb tags."
    )


def _parse_fields(
    reg_elem: ET.Element,
    default_access: str,
    enum_registry: dict[str, list[SvdEnumValue]],
) -> list[SvdField]:
    fields_container = _find_child(reg_elem, "fields")
    if fields_container is None:
        return []

    fields: list[SvdField] = []
    for f_elem in _iter_children(fields_container, "field"):
        fname = _clean_text(_find_child(f_elem, "name"))
        if not fname:
            continue
        fdesc = _clean_text(_find_child(f_elem, "description"))
        faccess = _clean_text(_find_child(f_elem, "access"), default_access)
        bit_offset, bit_width = _parse_bit_position(f_elem)
        enums = _parse_enumerated_values(f_elem, enum_registry)
        fields.append(
            SvdField(
                name=fname,
                description=fdesc,
                bit_offset=bit_offset,
                bit_width=bit_width,
                access=faccess,
                enums=enums,
            )
        )

    fields.sort(key=lambda f: (-f.bit_offset, f.name))
    return fields


def _expand_dim_instances(
    elem: ET.Element,
    name_template: str,
    base_offset: int,
) -> list[tuple[str, int]]:
    """Expand CMSIS-SVD <dim>/<dimIncrement>/<dimIndex> into (concrete_name, offset) pairs."""
    dim_el = _find_child(elem, "dim")
    inc_el = _find_child(elem, "dimIncrement")
    if dim_el is None or inc_el is None:
        return [(name_template, base_offset)]

    dim = _parse_svd_int(_clean_text(dim_el))
    inc = _parse_svd_int(_clean_text(inc_el))
    if dim <= 0:
        return []

    dim_index_el = _find_child(elem, "dimIndex")
    dim_index_raw = _clean_text(dim_index_el)
    indices: list[str] = []

    if dim_index_raw:
        if "," in dim_index_raw:
            indices = [part.strip() for part in dim_index_raw.split(",") if part.strip()]
        elif "-" in dim_index_raw:
            lo_s, hi_s = [p.strip() for p in dim_index_raw.split("-", 1)]
            if lo_s.isdigit() and hi_s.isdigit():
                indices = [str(i) for i in range(int(lo_s), int(hi_s) + 1)]
            elif len(lo_s) == 1 and len(hi_s) == 1:
                indices = [chr(c) for c in range(ord(lo_s), ord(hi_s) + 1)]

    if len(indices) < dim:
        indices = [str(i) for i in range(dim)]

    instances: list[tuple[str, int]] = []
    for k in range(dim):
        idx_str = indices[k]
        if "[%s]" in name_template:
            concrete_name = name_template.replace("[%s]", idx_str)
        elif "%s" in name_template:
            concrete_name = name_template.replace("%s", idx_str)
        else:
            concrete_name = f"{name_template}{idx_str}"
        instances.append((concrete_name, base_offset + k * inc))
    return instances


def _parse_registers(
    periph_elem: ET.Element,
    base_addr: int,
    default_size: int,
    default_access: str,
    default_reset_value: int,
) -> list[tuple[int, SvdRegister]]:
    """Parse <registers> (including nested <cluster> and <dim> arrays) for a peripheral."""
    regs_container = _find_child(periph_elem, "registers")
    if regs_container is None:
        return []

    enum_registry: dict[str, list[SvdEnumValue]] = {}
    reg_by_name: dict[str, tuple[int, SvdRegister]] = {}
    parsed_list: list[tuple[int, SvdRegister]] = []

    def _walk_container(container: ET.Element, offset_prefix: int, name_prefix: str) -> None:
        for child in container:
            tag = _strip_ns(child.tag)
            if tag == "cluster":
                cname = _clean_text(_find_child(child, "name"))
                c_off_el = _find_child(child, "addressOffset")
                c_off = _parse_svd_int(_clean_text(c_off_el), default=0) if c_off_el is not None else 0
                for inst_name, inst_off in _expand_dim_instances(child, cname, offset_prefix + c_off):
                    next_prefix = f"{name_prefix}{inst_name}_" if inst_name else name_prefix
                    _walk_container(child, inst_off, next_prefix)
                continue

            if tag != "register":
                continue

            rname_raw = _clean_text(_find_child(child, "name"))
            if not rname_raw:
                continue

            reg_derived = child.attrib.get("derivedFrom")
            offset_el = _find_child(child, "addressOffset")
            rel_offset = _parse_svd_int(_clean_text(offset_el), default=0) if offset_el is not None else 0

            if reg_derived and reg_derived in reg_by_name:
                _, parent_reg = reg_by_name[reg_derived]
                reg_copy = copy.deepcopy(parent_reg)
                rdesc = _clean_text(_find_child(child, "description"), reg_copy.description)
                size_el = _find_child(child, "size")
                rsize = _parse_svd_int(_clean_text(size_el), reg_copy.size_bits) if size_el is not None else reg_copy.size_bits
                reset_el = _find_child(child, "resetValue")
                rreset_str = _format_hex(_parse_svd_int(_clean_text(reset_el))) if reset_el is not None else reg_copy.reset_value
                raccess = _clean_text(_find_child(child, "access"), reg_copy.access)
                child_fields = _parse_fields(child, raccess, enum_registry)
                rfields = child_fields if child_fields else reg_copy.fields
            else:
                rdesc = _clean_text(_find_child(child, "description"))
                size_el = _find_child(child, "size")
                rsize = _parse_svd_int(_clean_text(size_el), default_size) if size_el is not None else default_size
                reset_el = _find_child(child, "resetValue")
                rreset_int = (
                    _parse_svd_int(_clean_text(reset_el), default_reset_value)
                    if reset_el is not None
                    else default_reset_value
                )
                rreset_str = _format_hex(rreset_int)
                raccess = _clean_text(_find_child(child, "access"), default_access)
                rfields = _parse_fields(child, raccess, enum_registry)

            for inst_name, total_offset in _expand_dim_instances(child, rname_raw, offset_prefix + rel_offset):
                full_name = f"{name_prefix}{inst_name}" if name_prefix else inst_name
                reg = SvdRegister(
                    name=full_name,
                    description=rdesc,
                    address_offset=_format_offset(total_offset),
                    absolute_address=_format_hex(base_addr + total_offset),
                    size_bits=rsize,
                    reset_value=rreset_str,
                    access=raccess,
                    fields=copy.deepcopy(rfields),
                )
                entry = (total_offset, reg)
                reg_by_name[full_name] = entry
                if full_name != inst_name:
                    reg_by_name.setdefault(inst_name, entry)
                parsed_list.append(entry)

    _walk_container(regs_container, 0, "")
    parsed_list.sort(key=lambda pair: (pair[0], pair[1].name))
    return parsed_list


def _parse_interrupts(periph_elem: ET.Element, periph_name: str) -> list[SvdInterrupt]:
    interrupts: list[SvdInterrupt] = []
    for irq_elem in _iter_children(periph_elem, "interrupt"):
        iname = _clean_text(_find_child(irq_elem, "name"))
        val_el = _find_child(irq_elem, "value")
        if not iname or val_el is None:
            continue
        irq_num = _parse_svd_int(_clean_text(val_el))
        idesc = _clean_text(_find_child(irq_elem, "description"))
        interrupts.append(
            SvdInterrupt(
                name=iname,
                value=irq_num,
                peripheral=periph_name,
                description=idesc,
            )
        )
    interrupts.sort(key=lambda i: (i.value, i.name))
    return interrupts


def validate_svd_xml(data: bytes) -> ET.Element:
    """Validate raw bytes are well-formed XML with a <device> root tag."""
    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise SvdValidationError(
            f"Invalid XML syntax in SVD file: {exc}. Please upload a valid CMSIS-SVD (.svd) file."
        ) from exc

    if _strip_ns(root.tag) != "device":
        raise SvdValidationError(
            f"Invalid SVD root element '<{_strip_ns(root.tag)}>'. "
            "Expected CMSIS-SVD root element '<device>'."
        )
    return root


def parse_svd_bytes(data: bytes) -> ParsedSvdDevice:
    """Parse a CMSIS-SVD XML byte buffer into peripherals, registers, bitfields, and IRQs."""
    root = validate_svd_xml(data)

    device_name = _clean_text(_find_child(root, "name"), "UnknownDevice")
    device_desc = _clean_text(_find_child(root, "description"))

    # Device-level defaults inherited by peripherals & registers
    default_size = _parse_svd_int(_clean_text(_find_child(root, "size")), default=32) if _find_child(root, "size") is not None else 32
    default_access = _clean_text(_find_child(root, "access"), "read-write")
    default_reset = _parse_svd_int(_clean_text(_find_child(root, "resetValue")), default=0) if _find_child(root, "resetValue") is not None else 0

    peripherals_container = _find_child(root, "peripherals")
    if peripherals_container is None:
        raise SvdValidationError("SVD file is missing required '<peripherals>' element.")

    raw_peripherals: dict[str, ET.Element] = {}
    peripheral_order: list[str] = []
    for p_elem in _iter_children(peripherals_container, "peripheral"):
        pname = _clean_text(_find_child(p_elem, "name"))
        if not pname:
            continue
        raw_peripherals[pname] = p_elem
        peripheral_order.append(pname)

    # Resolved cache: name -> (SvdPeripheralDetailResponse, list[(offset_int, SvdRegister)], group_name)
    resolved: dict[str, tuple[SvdPeripheralDetailResponse, list[tuple[int, SvdRegister]], str | None]] = {}

    def resolve_peripheral(name: str, stack: set[str]) -> tuple[SvdPeripheralDetailResponse, list[tuple[int, SvdRegister]], str | None]:
        if name in resolved:
            return resolved[name]
        if name in stack:
            raise SvdValidationError(f"Circular derivedFrom reference detected involving peripheral '{name}'.")
        if name not in raw_peripherals:
            raise SvdValidationError(f"Referenced derivedFrom peripheral '{name}' does not exist in SVD.")

        stack.add(name)
        p_elem = raw_peripherals[name]
        derived_from = p_elem.attrib.get("derivedFrom")

        base_addr_el = _find_child(p_elem, "baseAddress")
        p_size = _parse_svd_int(_clean_text(_find_child(p_elem, "size")), default_size) if _find_child(p_elem, "size") is not None else default_size
        p_access = _clean_text(_find_child(p_elem, "access"), default_access)
        p_reset = _parse_svd_int(_clean_text(_find_child(p_elem, "resetValue")), default_reset) if _find_child(p_elem, "resetValue") is not None else default_reset

        p_desc = _clean_text(_find_child(p_elem, "description"))
        p_group = _clean_text(_find_child(p_elem, "groupName")) or None

        # Interrupts are peripheral-instance specific (never inherited from parent)
        interrupts = _parse_interrupts(p_elem, name)

        if derived_from:
            parent_detail, parent_regs, parent_group = resolve_peripheral(derived_from, stack)
            base_addr = (
                _parse_svd_int(_clean_text(base_addr_el))
                if base_addr_el is not None
                else int(parent_detail.base_address, 16)
            )
            if not p_desc:
                p_desc = parent_detail.description
            if p_group is None:
                p_group = parent_group

            # Hard invariant: deep-copy parent registers and recompute absolute_address for child baseAddress
            merged_by_name: dict[str, tuple[int, SvdRegister]] = {}
            for offset_int, parent_reg in parent_regs:
                reg_copy = copy.deepcopy(parent_reg)
                reg_copy.absolute_address = _format_hex(base_addr + offset_int)
                merged_by_name[reg_copy.name] = (offset_int, reg_copy)

            # Apply any child register overrides or additions
            child_regs = _parse_registers(p_elem, base_addr, p_size, p_access, p_reset)
            for offset_int, child_reg in child_regs:
                merged_by_name[child_reg.name] = (offset_int, child_reg)

            reg_pairs = sorted(merged_by_name.values(), key=lambda pair: (pair[0], pair[1].name))
        else:
            if base_addr_el is None:
                raise SvdValidationError(f"Peripheral '{name}' is missing required '<baseAddress>' element.")
            base_addr = _parse_svd_int(_clean_text(base_addr_el))
            reg_pairs = _parse_registers(p_elem, base_addr, p_size, p_access, p_reset)

        detail = SvdPeripheralDetailResponse(
            peripheral=name,
            base_address=_format_hex(base_addr),
            derived_from=derived_from,
            description=p_desc,
            registers=[reg for _, reg in reg_pairs],
            interrupts=interrupts,
        )
        result = (detail, reg_pairs, p_group)
        resolved[name] = result
        stack.remove(name)
        return result

    peripherals_map: dict[str, SvdPeripheralDetailResponse] = {}
    groups_map: dict[str, str | None] = {}
    all_interrupts: list[SvdInterrupt] = []

    for pname in peripheral_order:
        detail, _, group_name = resolve_peripheral(pname, set())
        peripherals_map[pname] = detail
        groups_map[pname] = group_name
        all_interrupts.extend(detail.interrupts)

    all_interrupts.sort(key=lambda i: (i.value, i.name))

    return ParsedSvdDevice(
        device_name=device_name,
        description=device_desc,
        peripherals=peripherals_map,
        peripheral_order=peripheral_order,
        peripheral_groups=groups_map,
        interrupts=all_interrupts,
    )


def search_svd_device(
    device: ParsedSvdDevice,
    query: str,
    limit: int = 80,
) -> list[SvdSearchMatch]:
    """Search registers and bitfields across all peripherals (including derived ones)."""
    q = query.strip().lower()
    if not q:
        return []

    matches: list[SvdSearchMatch] = []
    for pname in device.peripheral_order:
        pdetail = device.peripherals[pname]
        p_lower = pname.lower()

        for reg in pdetail.registers:
            r_lower = reg.name.lower()
            r_desc_lower = reg.description.lower()
            full_reg_key = f"{p_lower}.{r_lower}"
            arrow_reg_key = f"{p_lower}->{r_lower}"

            if (
                q in r_lower
                or q in r_desc_lower
                or q in full_reg_key
                or q in arrow_reg_key
                or q == p_lower
            ):
                matches.append(
                    SvdSearchMatch(
                        match_type="register",
                        peripheral=pname,
                        register=reg.name,
                        field=None,
                        address=reg.absolute_address,
                        bit_range=None,
                        description=reg.description,
                    )
                )

            for field in reg.fields:
                f_lower = field.name.lower()
                f_desc_lower = field.description.lower()
                if q in f_lower or q in f_desc_lower:
                    msb = field.bit_offset + field.bit_width - 1
                    bit_range = f"[{msb}:{field.bit_offset}]" if field.bit_width > 1 else f"[{field.bit_offset}]"
                    matches.append(
                        SvdSearchMatch(
                            match_type="field",
                            peripheral=pname,
                            register=reg.name,
                            field=field.name,
                            address=reg.absolute_address,
                            bit_range=bit_range,
                            description=field.description,
                        )
                    )

    # Rank exact name matches first, then register matches, then alphabetical
    def _rank(item: SvdSearchMatch) -> tuple[int, int, str, str]:
        target_name = (item.field or item.register_name).lower()
        exact = 0 if target_name == q else (1 if target_name.startswith(q) else 2)
        kind_order = 0 if item.match_type == "register" else 1
        return (exact, kind_order, item.peripheral, item.register_name)

    matches.sort(key=_rank)
    return matches[:limit]
