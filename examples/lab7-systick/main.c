#include "TM4C123.h"

volatile uint32_t systick_counter = 0;  // Milliseconds, in steps of 100

int main(void)
{
	SYSCTL->RCGCGPIO |= (1 << 5);                   // Clock to Port F
	while ((SYSCTL->PRGPIO & (1 << 5)) == 0);       // Wait until Port F is ready

	GPIOF->DIR |= (1 << 3);                         // Green LED (PF3) out
	GPIOF->DEN |= (1 << 3);

	SysTick->LOAD = 5000000 - 1;                    // 5,000,000 clocks = 100 ms at 50 MHz
	SysTick->VAL  = 0;                              // Clear the current value
	SysTick->CTRL = (1 << 2) | (1 << 1) | (1 << 0);     // CLK_SRC (system clock), INTEN, ENABLE

	while (1)
	{
	}
}

void SysTick_Handler(void)
{
	systick_counter += 100;                         // 100 ms more
	GPIOF->DATA ^= (1 << 3);                        // Toggle the green LED
}
