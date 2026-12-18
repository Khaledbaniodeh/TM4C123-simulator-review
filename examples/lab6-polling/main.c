#include "TM4C123.h"

int main(void)
{
	SYSCTL->RCGCGPIO |= (1 << 5);                   // Clock to Port F
	while ((SYSCTL->PRGPIO & (1 << 5)) == 0);       // Wait until Port F is ready

	GPIOF->PUR |= (1 << 4);                         // Pull-up on SW1 (PF4)
	GPIOF->DIR |= (1 << 1);                         // Red LED (PF1) out
	GPIOF->DIR &= ~(1 << 4);                        // SW1 (PF4) in
	GPIOF->DEN |= (1 << 1) | (1 << 4);              // Both digital

	while (1)
	{
		if ((GPIOF->DATA & (1 << 4)) == 0)          // SW1 pressed (the pull-up makes it active low)
			GPIOF->DATA |= (1 << 1);                // Red LED on
		else
			GPIOF->DATA &= ~(1 << 1);               // Red LED off
	}
}
