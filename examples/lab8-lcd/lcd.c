#include "lcd.h"

//====================[ SysTick Delay Functions ]====================
void delay_us(int us)
{
	SysTick->CTRL = 0;
	SysTick->LOAD = (SystemCoreClock / 1000000) * us - 1;   // 50 clocks per microsecond
	SysTick->VAL  = 0;
	SysTick->CTRL = (1 << 2) | (1 << 0);                    // CLK_SRC, ENABLE: on, no interrupt
	while ((SysTick->CTRL & (1 << 16)) == 0);               // COUNT: wait until it reaches 0
	SysTick->CTRL = 0;
}

void delay_ms(int ms)
{
	while (ms--)
		delay_us(1000);
}

//====================[ LCD Helper Functions ]====================
void LCD_EnablePulse(void)
{
	delay_us(1);
	GPIOB->DATA |= (1 << 2);                        // EN (PB2) high
	delay_us(1);
	GPIOB->DATA &= ~(1 << 2);                       // EN low: the LCD latches the nibble
	delay_us(1);
}

void LCD_SendNibble(unsigned char nibble)
{
	GPIOB->DATA = (GPIOB->DATA & ~0xF0) | ((nibble << 4) & 0xF0);   // Nibble on PB4-PB7
	LCD_EnablePulse();
}

//====================[ LCD Initialization ]====================
void LCD_Init(void)
{
	SYSCTL->RCGCGPIO |= (1 << 1);                   // Clock to Port B
	while ((SYSCTL->PRGPIO & (1 << 1)) == 0);       // Wait until it's ready

	GPIOB->DIR  |= 0xF7;                            // PB0-PB2 (RS, RW, EN) and PB4-PB7 (D4-D7) out
	GPIOB->DEN  |= 0xF7;
	GPIOB->DATA &= ~0xF7;                           // All low (RW = 0: write)

	delay_ms(50);                                   // Let the LCD power up

	// Start in 8-bit mode three times, then switch to 4-bit
	LCD_SendNibble(0x03);
	delay_ms(5);
	LCD_SendNibble(0x03);
	delay_us(150);
	LCD_SendNibble(0x03);
	delay_us(150);
	LCD_SendNibble(0x02);                           // 4-bit mode
	delay_us(150);

	// Now in 4-bit mode: full commands
	LCD_Command(0x28);                              // 4-bit interface, 2 lines, 5x8 dots
	LCD_Command(0x0C);                              // Display on, cursor off
	LCD_Command(0x06);                              // Cursor moves right after each character
	LCD_Command(0x01);                              // Clear, cursor home
	delay_ms(2);
}

//====================[ LCD Command/Data API ]====================
void LCD_Command(unsigned char command)
{
	GPIOB->DATA &= ~(1 << 0);                       // RS (PB0) = 0: a command
	delay_us(1);
	LCD_SendNibble(command >> 4);                   // Upper nibble
	LCD_SendNibble(command & 0x0F);                 // Lower nibble
	delay_ms(2);
}

void LCD_Data(unsigned char data)
{
	GPIOB->DATA |= (1 << 0);                        // RS (PB0) = 1: a character
	delay_us(1);
	LCD_SendNibble(data >> 4);
	LCD_SendNibble(data & 0x0F);
	delay_ms(1);
}

void LCD_Clear(void)
{
	LCD_Command(0x01);                              // Clear, cursor home
	delay_ms(2);
}

void LCD_SetCursor(unsigned char row, unsigned char col)
{
	LCD_Command((row == 0 ? 0x80 : 0xC0) + col);    // DDRAM address: line 1 at 0x80, line 2 at 0xC0
	delay_ms(1);
}

void LCD_Print(char *str)
{
	while (*str)
		LCD_Data(*str++);
}
