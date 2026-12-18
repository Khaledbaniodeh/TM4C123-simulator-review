#include "TM4C123.h"

int main(void)
{
	SYSCTL->RCGCGPIO  |= (1 << 5);                  // Clock to Port F
	SYSCTL->RCGCTIMER |= (1 << 1);                  // Clock to Timer1
	while ((SYSCTL->PRGPIO  & (1 << 5)) == 0);      // Wait until both are ready
	while ((SYSCTL->PRTIMER & (1 << 1)) == 0);

	GPIOF->DIR |= (1 << 2);                         // Blue LED (PF2) out
	GPIOF->DEN |= (1 << 2);

	TIMER1->CTL  &= ~(1 << 0);                      // TAEN = 0: stop the timer while configuring
	TIMER1->CFG   = 0x4;                            // 16-bit mode
	TIMER1->TAMR  = 0x2;                            // Periodic, counting down
	TIMER1->TAPR  = 0xFF;                           // Prescaler 255: divide by 256
	TIMER1->TAILR = 0xFFFF;                         // Count 65,536 prescaled ticks
	TIMER1->ICR   = (1 << 0);                       // TATOCINT: clear any earlier time-out
	TIMER1->IMR  |= (1 << 0);                       // TATOIM: interrupt on time-out
	NVIC->ISER[0] = (1 << 21);                      // Timer1A is interrupt 21: bit 21 of ISER0
	TIMER1->CTL  |= (1 << 0);                       // TAEN = 1: start

	while (1)
	{
	}
}

void TIMER1A_Handler(void)
{
	if (TIMER1->MIS & (1 << 0))                     // A time-out
	{
		GPIOF->DATA ^= (1 << 2);                    // Toggle the blue LED
		TIMER1->ICR = (1 << 0);                     // Clear the flag
	}
}
