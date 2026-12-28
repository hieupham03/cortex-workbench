/* Synthetic Broken STM32F411RE Linker Script — Deliberate 16 KB Bootloader/App Overlap Bug!
 * Try fixing APP_FLASH ORIGIN from 0x08004000 -> 0x08008000 and LENGTH -> 448K! */
ENTRY(Reset_Handler)

_estack = 0x20020000;
_Min_Heap_Size = 0x400;
_Min_Stack_Size = 0x800;

MEMORY
{
  BOOTLOADER (rx)   : ORIGIN = 0x08000000, LENGTH = 32K
  APP_FLASH  (rx)   : ORIGIN = 0x08004000, LENGTH = 464K
  NVM_CONFIG (r)    : ORIGIN = 0x08078000, LENGTH = 32K
  RAM        (xrw)  : ORIGIN = 0x20000000, LENGTH = 128K
}

SECTIONS
{
  .isr_vector : { KEEP(*(.isr_vector)) } >APP_FLASH
  .text       : { *(.text*) }            >APP_FLASH
  .rodata     : { *(.rodata*) }          >APP_FLASH
  .data       : { *(.data*) }            >RAM AT> APP_FLASH
  .bss        : { *(.bss*) }             >RAM
}
