@ Example 2: cycle the RGB LED through red, blue, green
@ The ENCS4110 Experiment 5 program, changed from Keil to GNU assembler syntax.
@ Only comments, labels and directives differ; every instruction is the lab's.
@ Original code (c) 2026 Mohammad Abu-Shelbaia, MIT license.
        .syntax unified
        .equ    RCGCGPIO, 0x400FE608     @ Clock gating for the GPIO ports
        .equ    GPIOF_DIR, 0x40025400    @ Port F direction
        .equ    GPIOF_DEN, 0x4002551C    @ Port F digital enable
        .equ    GPIOF_RGB, 0x40025038    @ Port F DATA, masked to PF1-PF3: 0x40025000 + (0x0E << 2)

        .equ    PORTF, (1 << 5)          @ RCGCGPIO bit for Port F
        .equ    RED, (1 << 1)            @ PF1
        .equ    BLUE, (1 << 2)           @ PF2
        .equ    GREEN, (1 << 3)          @ PF3
        .equ    RGB_PINS, (RED + BLUE + GREEN)
        .equ    DELAY_COUNT, 10000000    @ About 0.6 s at 50 MHz

        .text                            @ Code section
        .thumb                           @ Use Thumb instruction set
        .global main                     @ Export symbol
        .thumb_func
main:
        BL      PF_Init                  @ Initialize Port F
        LDR     R1, =GPIOF_RGB           @ Writes here change PF1-PF3 only
loop:
        MOV     R0, #RED                 @ Red
        STR     R0, [R1]
        LDR     R0, =DELAY_COUNT
        BL      DELAY

        MOV     R0, #BLUE                @ Blue
        STR     R0, [R1]
        LDR     R0, =DELAY_COUNT
        BL      DELAY

        MOV     R0, #GREEN               @ Green
        STR     R0, [R1]
        LDR     R0, =DELAY_COUNT
        BL      DELAY
        B       loop                     @ Repeat

        .thumb_func
DELAY:
        SUBS    R0, R0, #1               @ Decrement counter
        BNE     DELAY                    @ Loop until zero
        BX      LR                       @ Return

        .thumb_func
PF_Init:
        LDR     R1, =RCGCGPIO
        LDR     R0, [R1]
        ORR     R0, R0, #PORTF           @ Enable Port F clock
        STR     R0, [R1]
        NOP                              @ Give the clock time to start
        NOP
        LDR     R1, =GPIOF_DIR
        LDR     R0, [R1]
        ORR     R0, R0, #RGB_PINS        @ PF1-PF3 as outputs
        STR     R0, [R1]

        LDR     R1, =GPIOF_DEN
        LDR     R0, [R1]
        ORR     R0, R0, #RGB_PINS        @ PF1-PF3 digital
        STR     R0, [R1]
        BX      LR                       @ Return
