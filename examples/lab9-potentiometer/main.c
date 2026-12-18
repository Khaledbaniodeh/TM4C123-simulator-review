#include "TM4C123.h"

volatile uint32_t adc_value;

int main(void)
{
	SYSCTL->RCGCGPIO |= (1 << 4) | (1 << 5);        // Clocks to Port E (PE3 = AIN0) and Port F (LED)
	SYSCTL->RCGCADC  |= (1 << 0);                   // Clock to ADC0
	while ((SYSCTL->PRGPIO & 0x30) != 0x30);        // Wait until Ports E and F are ready
	while ((SYSCTL->PRADC & (1 << 0)) == 0);        // Wait until ADC0 is ready

	GPIOE->AFSEL |= (1 << 3);                       // PE3: alternate function
	GPIOE->DEN   &= ~(1 << 3);                      // Not digital
	GPIOE->AMSEL |= (1 << 3);                       // Analog
	GPIOE->DIR   &= ~(1 << 3);                      // Input (a don't-care once AMSEL is set)

	ADC0->ACTSS  &= ~(1 << 3);                      // Sequencer 3 off while configuring
	ADC0->EMUX   &= ~0xF000;                        // Sequencer 3 trigger (bits 15:12) = 0: software
	ADC0->SSMUX3  = 0;                              // Input: channel 0 (AIN0)
	ADC0->SSCTL3  = (1 << 1) | (1 << 2);            // END0, IE0: one sample, then set the flag
	ADC0->ACTSS  |= (1 << 3);                       // Sequencer 3 on

	GPIOF->DIR |= (1 << 3);                         // Green LED (PF3) out
	GPIOF->DEN |= (1 << 3);

	while (1)
	{
		ADC0->PSSI = (1 << 3);                      // Start a conversion on sequencer 3
		while ((ADC0->RIS & (1 << 3)) == 0);        // Wait until it's done
		adc_value = ADC0->SSFIFO3;                  // Read the result
		ADC0->ISC = (1 << 3);                       // Clear the done flag

		if (adc_value >= 2048)                      // 12 bits: 0 to 4095, so 2048 is about 1.65 V
			GPIOF->DATA |= (1 << 3);                // Above half: green on
		else
			GPIOF->DATA &= ~(1 << 3);               // Below half: green off
	}
}
