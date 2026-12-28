/**
 * STM32F411RE Bare-Metal Live Demo Firmware for Cortex Workbench.
 *
 * - Runs on 16 MHz internal HSI (zero external crystal dependency: works on Nucleo-F411RE & BlackPill F411)
 * - Blinks BOTH PA5 (Nucleo LD2) and PC13 (BlackPill LED) at ~1 Hz via TIM2 + SysTick
 * - Fires real SysTick (100 Hz) and TIM2 (2 Hz, IRQ 28) hardware interrupts
 * - Populates authentic .isr_vector, .text, .rodata, .data (LMA->VMA), and .bss sections
 */

#include <stdint.h>

/* ---- STM32F411RE Memory-Mapped Peripheral Registers (RM0383) ---- */
#define REG32(addr) (*(volatile uint32_t *)(addr))

#define RCC_AHB1ENR   REG32(0x40023830UL)
#define RCC_APB1ENR   REG32(0x40023840UL)

#define GPIOA_MODER   REG32(0x40020000UL)
#define GPIOA_ODR     REG32(0x40020014UL)

#define GPIOC_MODER   REG32(0x40020800UL)
#define GPIOC_ODR     REG32(0x40020814UL)

#define TIM2_CR1      REG32(0x40000000UL)
#define TIM2_DIER     REG32(0x4000000CUL)
#define TIM2_SR       REG32(0x40000010UL)
#define TIM2_CNT      REG32(0x40000024UL)
#define TIM2_PSC      REG32(0x40000028UL)
#define TIM2_ARR      REG32(0x4000002CUL)

#define SYST_CSR      REG32(0xE000E010UL)
#define SYST_RVR      REG32(0xE000E014UL)
#define SYST_CVR      REG32(0xE000E018UL)
#define NVIC_ISER0    REG32(0xE000E100UL)
#define SCB_CPACR     REG32(0xE000ED88UL)

/* ---- Linker Script Symbols ---- */
extern uint32_t _estack;
extern uint32_t _sidata;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;

/* ---- .rodata (Flash Read-Only Constants) ---- */
const char FIRMWARE_BANNER[] = "Cortex-Workbench STM32F411RE Live Hardware Demo v1.0";

const uint16_t SINE_LUT[128] = {
    2048, 2148, 2248, 2348, 2447, 2545, 2642, 2737, 2831, 2923, 3013, 3100, 3185, 3267, 3346, 3423,
    3495, 3565, 3630, 3692, 3750, 3804, 3853, 3898, 3939, 3975, 4007, 4034, 4056, 4073, 4085, 4093,
    4095, 4093, 4085, 4073, 4056, 4034, 4007, 3975, 3939, 3898, 3853, 3804, 3750, 3692, 3630, 3565,
    3495, 3423, 3346, 3267, 3185, 3100, 3013, 2923, 2831, 2737, 2642, 2545, 2447, 2348, 2248, 2148,
    2048, 1947, 1847, 1747, 1648, 1550, 1453, 1358, 1264, 1172, 1082,  995,  910,  828,  749,  672,
     600,  530,  465,  403,  345,  291,  242,  197,  156,  120,   88,   61,   39,   22,   10,    2,
       0,    2,   10,   22,   39,   61,   88,  120,  156,  197,  242,  291,  345,  403,  465,  530,
     600,  672,  749,  828,  910,  995, 1082, 1172, 1264, 1358, 1453, 1550, 1648, 1747, 1847, 1947,
};

/* ---- .data (Initialized Globals: Flash LMA -> SRAM VMA Copy on Boot) ---- */
volatile uint32_t g_blink_period_ticks = 50U;   /* 50 * 10ms = 500ms toggle (~1 Hz blink) */
volatile uint32_t g_pa5_mask = (1UL << 5);      /* Nucleo-F411RE LD2 (PA5) */
volatile uint32_t g_pc13_mask = (1UL << 13);    /* BlackPill F411 LED (PC13) */
volatile uint32_t g_pid_gains[4] = {120U, 15U, 8U, 4095U};

/* ---- .bss (Zero-Initialized Globals: SRAM Only, 0 Bytes in Flash) ---- */
volatile uint32_t g_systick_ticks;
volatile uint32_t g_tim2_irqs;
volatile uint32_t g_filter_accum;
volatile uint32_t g_telemetry_ring[256];

/* ---- Prototypes ---- */
int main(void);
void Reset_Handler(void);
void Default_Handler(void);
void HardFault_Handler(void);
void SysTick_Handler(void);
void TIM2_IRQHandler(void);

/* ---- Interrupt Vector Table (STM32F411RE: Entry 0 MSP + 15 Core + 86 IRQs) ---- */
__attribute__((section(".isr_vector"), used))
const uint32_t g_pfnVectors[102] = {
    [0]  = (uint32_t)&_estack,
    [1]  = (uint32_t)Reset_Handler,
    [2]  = (uint32_t)Default_Handler,    /* NMI */
    [3]  = (uint32_t)HardFault_Handler,  /* HardFault */
    [4]  = (uint32_t)Default_Handler,    /* MemManage */
    [5]  = (uint32_t)Default_Handler,    /* BusFault */
    [6]  = (uint32_t)Default_Handler,    /* UsageFault */
    [11] = (uint32_t)Default_Handler,    /* SVCall */
    [14] = (uint32_t)Default_Handler,    /* PendSV */
    [15] = (uint32_t)SysTick_Handler,    /* SysTick (Custom 100 Hz) */
    /* External IRQs (Index = 16 + IRQ_Number) */
    [16 + 0]  = (uint32_t)Default_Handler, /* WWDG */
    [16 + 6]  = (uint32_t)Default_Handler, /* EXTI0 */
    [16 + 28] = (uint32_t)TIM2_IRQHandler, /* TIM2 (Custom 2 Hz LED/Timer IRQ) */
    [16 + 38] = (uint32_t)Default_Handler, /* USART2 */
};

void Default_Handler(void) {
    while (1) {
        __asm volatile("nop");
    }
}

void HardFault_Handler(void) {
    while (1) {
        __asm volatile("bkpt #0");
    }
}

void Reset_Handler(void) {
    /* 1. Copy .data from Flash LMA (_sidata) to SRAM VMA (_sdata.._edata) */
    uint32_t *src = &_sidata;
    uint32_t *dst = &_sdata;
    while (dst < &_edata) {
        *dst++ = *src++;
    }
    /* 2. Zero-fill .bss (_sbss.._ebss) */
    dst = &_sbss;
    while (dst < &_ebss) {
        *dst++ = 0U;
    }
    /* 3. Enable Cortex-M4F FPU (CP10 + CP11 Full Access) */
    SCB_CPACR |= (0xFUL << 20);
    __asm volatile("dsb\nisb");

    (void)main();
    while (1) {
        __asm volatile("nop");
    }
}

__attribute__((noinline))
static void System_GPIO_Init(void) {
    /* Enable GPIOA (bit 0) and GPIOC (bit 2) peripheral clocks */
    RCC_AHB1ENR |= (1UL << 0) | (1UL << 2);
    __asm volatile("dsb");

    /* Configure PA5 (Nucleo LD2) as General Purpose Output (MODER5 = 0b01) */
    GPIOA_MODER = (GPIOA_MODER & ~(0x3UL << 10)) | (0x1UL << 10);

    /* Configure PC13 (BlackPill LED) as General Purpose Output (MODER13 = 0b01) */
    GPIOC_MODER = (GPIOC_MODER & ~(0x3UL << 26)) | (0x1UL << 26);

    /* Turn PA5 ON and PC13 ON (active-low on BlackPill) at startup */
    GPIOA_ODR |= g_pa5_mask;
    GPIOC_ODR &= ~g_pc13_mask;
}

__attribute__((noinline))
static void System_Timers_Init(void) {
    /* Enable TIM2 clock on APB1 (bit 0) */
    RCC_APB1ENR |= (1UL << 0);
    __asm volatile("dsb");

    /* TIM2 @ 16 MHz HSI: PSC=15999 -> 1 kHz tick; ARR=499 -> 2 Hz update IRQ (500ms) */
    TIM2_PSC = 15999UL;
    TIM2_ARR = 499UL;
    TIM2_CNT = 0UL;
    TIM2_DIER = 1UL;             /* UIE: Update Interrupt Enable */
    NVIC_ISER0 = (1UL << 28);    /* Enable TIM2_IRQn (IRQ 28) in NVIC */
    TIM2_CR1 = 1UL;              /* CEN: Counter Enable */

    /* SysTick @ 16 MHz HSI -> 100 Hz (10 ms tick) */
    SYST_RVR = 160000UL - 1UL;
    SYST_CVR = 0UL;
    SYST_CSR = 0x7UL;            /* CLKSOURCE=HCLK | TICKINT | ENABLE */
}

void SysTick_Handler(void) {
    g_systick_ticks++;
}

void TIM2_IRQHandler(void) {
    if (TIM2_SR & 1UL) {
        TIM2_SR &= ~1UL; /* Clear UIF */
        g_tim2_irqs++;
        /* Toggle both Nucleo PA5 and BlackPill PC13 every 500ms (~1 Hz blink) */
        GPIOA_ODR ^= g_pa5_mask;
        GPIOC_ODR ^= g_pc13_mask;
    }
}

__attribute__((noinline))
static uint32_t Signal_Filter_Step(uint32_t idx) {
    volatile uint32_t window[16];
    uint32_t sum = 0U;
    for (uint32_t i = 0U; i < 16U; i++) {
        window[i] = SINE_LUT[(idx + i) & 127U];
        sum += window[i];
    }
    return (sum >> 4) + (g_pid_gains[0] & 0xFFU);
}

__attribute__((noinline))
static void Telemetry_Compute_Step(uint32_t step) {
    uint32_t filtered = Signal_Filter_Step(step);
    g_filter_accum = filtered;
    g_telemetry_ring[step & 255U] = filtered ^ TIM2_CNT ^ (uint32_t)FIRMWARE_BANNER[step & 31U];
}

int main(void) {
    System_GPIO_Init();
    System_Timers_Init();

    uint32_t step = 0U;
    while (1) {
        Telemetry_Compute_Step(step++);
        for (volatile uint32_t d = 0U; d < 2000U; d++) {
            __asm volatile("nop");
        }
    }
}
