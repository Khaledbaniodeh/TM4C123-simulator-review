#ifndef LCD_H
#define LCD_H

#include "TM4C123.h"

// Wiring, all on Port B: RS = PB0, RW = PB1, EN = PB2, D4-D7 = PB4-PB7

void LCD_Init(void);
void LCD_Command(unsigned char cmd);
void LCD_Data(unsigned char data);
void LCD_Clear(void);
void LCD_SetCursor(unsigned char row, unsigned char col);
void LCD_Print(char *str);
void delay_us(int us);
void delay_ms(int ms);

#endif
