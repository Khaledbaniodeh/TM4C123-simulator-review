/*
 * ENCS4110 Experiment 9, lab work 1: TIMER0A starts an ADC0 conversion of a
 * TMP36 sensor on AIN0 (PE3) once a second. The lab gives the register
 * settings, not a whole program; they are used here exactly as written, in a
 * program that follows the lab's example 2.
 */
#include "TM4C123.h"

volatile uint32_t adc_value;
volatile float temp;
volatile uint32_t conversions;

void ADC0SS3_Handler(void)
{
    adc_value = ADC0->SSFIFO3 & 0xFFF;
    temp = adc_value * 330.0f / 4096 - 50;
    conversions++;
    ADC0->ISC = (1 << 3);
}

int main(void)
{
    SYSCTL->RCGCGPIO |= (1 << 4);
    SYSCTL->RCGCADC |= (1 << 0);
    SYSCTL->RCGCTIMER |= (1 << 0);
    while ((SYSCTL->PRGPIO & (1 << 4)) == 0);
    while ((SYSCTL->PRADC & (1 << 0)) == 0);
    while ((SYSCTL->PRTIMER & (1 << 0)) == 0);

    GPIOE->AFSEL |= (1 << 3);
    GPIOE->DEN &= ~(1 << 3);
    GPIOE->AMSEL |= (1 << 3);
    GPIOE->DIR &= ~(1 << 3);

    ADC0->ACTSS &= ~(1 << 3);
    ADC0->EMUX = (ADC0->EMUX & ~0xF000) | 0x5000;   // Sequencer 3 trigger (bits 15:12) = 0x5: timer
    ADC0->SSMUX3 = 0;                               // AIN0 (PE3)
    ADC0->SSCTL3 = (1 << 1) | (1 << 2);             // END0, IE0: no TS0, so the pin is read
    ADC0->IM |= (1 << 3);
    NVIC_EnableIRQ(ADC0SS3_IRQn);
    ADC0->ACTSS |= (1 << 3);

    TIMER0->CTL = 0;
    TIMER0->CFG = 0;                                // 32-bit
    TIMER0->TAMR = 0x2;                             // Periodic
    TIMER0->TAILR = 50000000 - 1;                   // 1 s at 50 MHz
    TIMER0->CTL  |= (1 << 5) | (1 << 0);            // TAOTE: trigger the ADC; TAEN: start

    while (1)
    {
    }
}
