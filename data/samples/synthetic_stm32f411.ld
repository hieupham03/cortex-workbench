/* Synthetic STM32F411RE GNU ld Linker Script (Valid Bootloader + App + Config layout) */
ENTRY(Reset_Handler)

_estack = ORIGIN(RAM) + LENGTH(RAM);
_Min_Heap_Size = 0x400;   /* 1 KB Heap */
_Min_Stack_Size = 0x800;  /* 2 KB Stack */

MEMORY
{
  BOOTLOADER (rx)   : ORIGIN = 0x08000000, LENGTH = 32K
  APP_FLASH  (rx)   : ORIGIN = 0x08008000, LENGTH = 448K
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
