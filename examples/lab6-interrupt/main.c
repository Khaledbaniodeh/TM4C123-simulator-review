#include "TM4C123.h"

int main(void)
{
	SYSCTL->RCGCGPIO |= (1 << 5);                   // Clock to Port F
	while ((SYSCTL->PRGPIO & (1 << 5)) == 0);       // Wait until Port F is ready

	GPIOF->LOCK = 0x4C4F434B;                       // "LOCK" in ASCII: unlocks the commit register
	GPIOF->CR  |= (1 << 0);                         // Make PF0 (SW2) configurable
	GPIOF->LOCK = 0;

	// Pins: green LED (PF3) out, SW1 (PF4) and SW2 (PF0) in
	GPIOF->DIR |= (1 << 3);
	GPIOF->DIR &= ~((1 << 4) | (1 << 0));
	GPIOF->DEN |= (1 << 3) | (1 << 4) | (1 << 0);
	GPIOF->PUR |= (1 << 4) | (1 << 0);              // Pull-ups on the switches: pressed reads 0

	// Interrupts on the falling edge (the press), for PF4 and PF0
	GPIOF->IS  &= ~((1 << 4) | (1 << 0));           // Edge-sensitive
	GPIOF->IBE &= ~((1 << 4) | (1 << 0));           // One edge only...
	GPIOF->IEV &= ~((1 << 4) | (1 << 0));           // ...the falling one
	GPIOF->ICR  = (1 << 4) | (1 << 0);              // Clear any earlier edge
	GPIOF->IM  |= (1 << 4) | (1 << 0);              // Unmask

	NVIC->ISER[0] = (1 << 30);                      // Port F is interrupt 30: bit 30 of ISER0
	// NVIC_EnableIRQ(GPIOF_IRQn);                  // The same, with the CMSIS function

	while (1)
	{
	}
}

void GPIOF_Handler(void)
{
	if (GPIOF->MIS & (1 << 4))                      // SW1 (PF4) caused it
	{
		GPIOF->DATA |= (1 << 3);                    // Green on
		GPIOF->ICR = (1 << 4);                      // Clear SW1's flag
	}
	if (GPIOF->MIS & (1 << 0))                      // SW2 (PF0) caused it (checked separately:
	{                                               // both flags can be set at once)
		GPIOF->DATA &= ~(1 << 3);                   // Green off
		GPIOF->ICR = (1 << 0);                      // Clear SW2's flag
	}
}
