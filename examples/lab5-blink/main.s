@ Example 1: blink the red LED (PF1)
@ The ENCS4110 Experiment 5 program, changed from Keil to GNU assembler syntax.
@ Only comments, labels and directives differ; every instruction is the lab's.
@ Original code (c) 2026 Mohammad Abu-Shelbaia, MIT license.
        .syntax unified
        .equ    RCGCGPIO, 0x400FE608     @ Clock gating for the GPIO ports
        .equ    GPIOF_DIR, 0x40025400    @ Port F direction
        .equ    GPIOF_DEN, 0x4002551C    @ Port F digital enable
        .equ    GPIOF_PF1, 0x40025008    @ Port F DATA, masked to PF1: 0x40025000 + (0x02 << 2)

        .equ    PORTF, (1 << 5)          @ RCGCGPIO bit for Port F
        .equ    RED, (1 << 1)            @ PF1
        .equ    DELAY_COUNT, 1000000     @ About 60 ms at 50 MHz

        .text                            @ Code section
        .thumb                           @ Use Thumb instruction set
        .global main                     @ Export symbol

        .thumb_func
main:
        LDR     R1, =RCGCGPIO
        LDR     R0, [R1]                 @ Read current value
        ORR     R0, R0, #PORTF           @ Enable Port F clock
        STR     R0, [R1]                 @ Write back
        NOP                              @ Give the clock time to start
        NOP

        LDR     R1, =GPIOF_DIR
        LDR     R0, [R1]
        ORR     R0, R0, #RED             @ PF1 as output
        STR     R0, [R1]

        LDR     R1, =GPIOF_DEN
        LDR     R0, [R1]
        ORR     R0, R0, #RED             @ PF1 digital
        STR     R0, [R1]

        LDR     R1, =GPIOF_PF1           @ Writes here change PF1 only
loop:
        MOV     R0, #RED                 @ Red LED on
        STR     R0, [R1]
        LDR     R0, =DELAY_COUNT
        BL      DELAY

        MOV     R0, #0                   @ Red LED off
        STR     R0, [R1]
        LDR     R0, =DELAY_COUNT
        BL      DELAY

        B       loop                     @ Repeat

        .thumb_func
DELAY:
        SUBS    R0, R0, #1               @ Decrement counter
        BNE     DELAY                    @ Loop until zero
        BX      LR                       @ Return
