import { inflateSync } from "node:zlib";

/*!
 * Antialiased 21px DejaVu Sans glyphs, generated with scripts/chart-font-atlas.c.
 * Source https://dejavu-fonts.github.io/
 *
 * Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved.
 * Bitstream Vera is a trademark of Bitstream, Inc.
 * DejaVu changes are in public domain.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of the fonts accompanying this license ("Fonts") and associated
 * documentation files (the "Font Software"), to reproduce and distribute the
 * Font Software, including without limitation the rights to use, copy, merge,
 * publish, distribute, and/or sell copies of the Font Software, and to permit
 * persons to whom the Font Software is furnished to do so, subject to the
 * following conditions:
 *
 * The above copyright and trademark notices and this permission notice shall
 * be included in all copies of one or more of the Font Software typefaces.
 *
 * The Font Software may be modified, altered, or added to, and in particular
 * the designs of glyphs or characters in the Fonts may be modified and
 * additional glyphs or characters may be added to the Fonts, only if the fonts
 * are renamed to names not containing either the words "Bitstream" or the word
 * "Vera".
 *
 * This License becomes null and void to the extent applicable to Fonts or Font
 * Software that has been modified and is distributed under the "Bitstream
 * Vera" names.
 *
 * The Font Software may be sold as part of a larger software package but no
 * copy of one or more of the Font Software typefaces may be sold by itself.
 *
 * THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 * OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT,
 * TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL BITSTREAM OR THE GNOME
 * FOUNDATION BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING
 * ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF
 * THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE
 * FONT SOFTWARE.
 *
 * Except as contained in this notice, the names of Gnome, the Gnome
 * Foundation, and Bitstream Inc., shall not be used in advertising or
 * otherwise to promote the sale, use or other dealings in this Font Software
 * without prior written authorization from the Gnome Foundation or Bitstream
 * Inc., respectively. For further information, contact: fonts at gnome dot
 * org.
 */
const atlas = `
eJzVWwd8lMW2P7ub7CbZTXbTSOgloSO9SVdAREBQpERFsUNARb1eBUGa9CDFQglNQIoUUZAmiPQWaQEMHWJ6b2zN7v855ft2w9Vr
/733hpD5n/lmzpyZOTNz5szEQEQUoDPrzBfR7Z6f8+h8BM13oPZahBMP6qcgrVmvLz9C1bD2v/8O05jNZlF4qTuctHnfkAw3ThO1
xhuSqonpRGNxnyRfwINE32Uz2Bo+ofxekogs5UuJRqKrLDoYjxF9VeIvyZXOYPIv+ZLB4b5Fz91LElEfxBGtsQfKovMQRZS+XxE4
OZmoMcZKqhIWEL2GNpwI1liMoovyopXsKmyz+Q5Kj4+NJhrpEZVto6AyzK6V17DDjEXUFgeVvC2xU4F+ae7XTZJDh2y43BtfiWDY
9PJmF3B3hKyiRXwROiu1jcSHCozHp512P1nHP6/p8wV4qhsAN6t7j077wOKzhSg8NEInOBR55S3wwnwOIzTmMDN1T7KnTxW5n8FD
RBTrSAzr75jMc+StZtESu5lonVVPRJ/ncjGPphDR22hI9DCe4mWPsZR/owEZb+8SlSSyUp9b9TSvrJZIaeBKDOtnn0pt3IpaUK8z
jozpfn7nT+n0CZn2Ex2V9HGuZjS/rGfE+rvVREJd23QyOxcRRbvn8gTNgasB1Basp9L38JQX0Y1kSsZulhBduOznYealotwJLGVT
ViiL5pf1DBecH8UgXtYwN9txohNZpDo335ZWenZiJSlMdxcf1rWSPIJvGhgaTJkryUymRt6wDx19yW5IreOlNBM9yGiukrMwZ6ij
pCeDZTnUEt8SPVjsfIbp4ReUgGFE1CwD4+hDdKe1GM7y1UzBBsfXRJNwgo0HhZ+BszJRLSuS+kYa7ptuLcdSIup/V6ji+YZX8TYR
1fnkqr3k+Gh/al/uHqDXmrX68iPefwEai57p9wg2LU1ZB4loAh4m0qVl6Ij6c71bin5ElMIaa0AhEVXDDWKSsqlVFTeJSO8pYiJd
BlOvRXiUT7l5RKRNzWQaNo7xJFPmIZbrFXTn1Va2MXlpQXkjxqd8KyP2lrOxeRbvE1ENnOK9XB78c29+j/uJaCtnvQrP/Nw/X3Is
0rNYnpo8/3BelvMRPBeUNyYSdRnJHBTEeD5xURkIgaof68iQccYc44SiVfEXB6YebE8UMd/mudCX9/WHNs/53kSBYws/i7/4ROp3
rWvIEjPn/hK/MG1ISAinLdjgoxN/mTrhu7QNr0j9E/UZNDo/f5qJVTQbibQXnfR3d1JXtKIAjUGvtbN6E8Rvg1an032PEeLHQOYA
PuHoUraWRbFI5OTb6MPjo6UGFkW5v+Dky3iSxzudfE8Jtu/l5GCM5PF6TxUW+Red5GQvuVgvQgMWaTJSONkeM3k8E+15nJKh4XGw
xmw0ExmnXbXnbGpCRCFneY/ZHyD6CKk9AmK/RFqgyYYOrMXX8Ew/XOAFx2LDOCzj8EFcnA++NFJ95CzBOA5roswn1Zv3kg8HH768
NkPMl0gLopBzqgxkmn7dkbvpPqJgrTnIbBm45BZg+nkx2sazMLRy64i6ArEt5J9GLyo6NdqLeCf6P7TkXJHtx3mViZ6WH/Kb0+A9
LzezhD5+R+y1LLQAqii4FLUlqoc0MSCk/RYvyMTFyuqqXYKtYm/3X4+NfhwF7cIqsUOFHcciUbhKMpQF+F1V+Xv4QDHcdccfyXSm
bWbGQ5H88ibR4X+3DTe22ABXZclCcxOPKJJeQUseBzZeju+ILy5A/uwgBZbvrSsyBrdcgXxlj6ANfMXhIR5rFLgeCc+u6VXbENll
PTxtRkgR3G+RYeCmq7a7KYktuGKahA1lugMoJRe6VdzOPU/B/smXKil4vPt+i8T17R+TxJqDPwUr+BX0JYmrFG0kBW8tiFKx3bt0
NPfFogqLV55fwKKL98kiL1JF2EDJ/GswqdR6aU5lUovltiJaHN84sPqwG7gdILNF5GCAUmQZxv8nDMvG40PXP1LbUO3JK0gNVKy+
vDakf3zzNXvJ2WlR3i6utvCa7act3JTsVQZlXjWw4mjXIHO/A0ainUhSqq7qYduhCEOQrVHwu/im8up826UPgok+wOZUziYlgt6D
J+XhkIghWVjC5k5D4vZFDrVFGS9XGdBqs5T0LLYKpvQKCR+ShYVE/juFOGeYmH5jzt21nhsXKLv4YXVYPvTC/lKa2p5MPwlnMCNb
qEmWJ0bCQVAt3H3M/uUh1pNvkHA25kukz0ETCYfiuFLogDpH66NELhA0lxsZLBjy0JYDuby23njVmn5omI4ZEyLs0Rnv4ovGAdGv
uzCkOYq5tImYUUmFo2glvmhkiH7NlWYm3dg0AM411Ygi1nGNTHqADClY3Tiwanypq+NzOMRHYgR2zwE36qgFUseDGxUUj+SWwIpG
AVVGlWEWzZEyXLAQ9d+Z4ypNGhekSNp7Z54zdWnVn9ecKVJlGlE7YHbtgEZrcUY7F2zCkCYJPdfhX5z5Eiycr6YeeIDnbbjGg8u0
iDPwfILbRE8eLLadeORJufTzc8bXEvnd4cYYcVPZEU0LX69niJntZrosFnks0RJVnXXZlr29N+tcrVFnnIlV4ocqBjXdoDH6BfPd
Wfn/S+EXdu8wrSnE6M0RMGiboh/aHiuLIU3jVh9mABffY1ZszIQU4OZ0foobdgLIWni/LHACrkl+KqdhJ4HUOa1UOvb9K8DVKQ3V
hNbzMoHzY5UtgXQ9V5Uo9fEQOPiruDBtYIj+N02dXwn/rRxv96Y5zX2y7wcujaulitNrVTE8R0aGq10zcLMNzu1Dg5SEkGd3u1C6
pq7KoN5JVSDj0K8cKF1bj02p/uvvwrkjLog1cXkhcDQ+Qq3vPbX5mxNa+Mhi1JgDzabn99623VxRhyYJoYvqvbXiwZCgh9LYYsHC
O/hciHaUHYiJoo5jBotr3XKN4h924DmRMwPCCKU8BNCvhHJE/yKI1JjDwzgd+tquVFt+8qfqkqh5t1jp0YPiXB+wA7Zl/arqzQ1H
HkEZy6jZiANVlQJ9821NmcWwQeett27eUdLcSgkiitlUWLojZvFttms1a89kr5rNeGdtu01kxqtve4KI5mN9/YC6K9k0I/uU+WlE
dDJXxzfw2+xEMmY++3IyhxubLGkBWrzjDGLx6nqG2ktxu8kS7KDOGExUPZexz2YT75CFdBmX/Ynqbi0u21X344wdT+n49rlKQxWD
bie+ipC41bFYHgd/j9IFPaP8Ix9Z574hdcjvA6uy/KkmEEW/cyDDkbHtUalCpLhO7oNqy7CwEMjxVylDfs5yPKGScZjdArtUcj/q
UZK7uqTqeL5nRrRiiExjZ3NT6W2tED2tIICf43qK0RCK1EosaMr6AziY0ke71NkyhuuaVLrmSOYWUntZw2W0o678HMjD+1hKq/GB
OrgoMYZozUYzN73Kc3Y/5rXCMIWKUIsooMEKlEdxSKTJRDcvbMyhoV4izmhkMfuKSiqH5B6Cg1+10TbX/bIYvY+vFTgAtxQ4ESkc
6qqNsmGBKsPlcA49JafGGcmsMQez8Qh+a3+WI+fChsFGou45StaZ1MmJi8/W0Ic3eWLDeP9b2K5soDQExaHqgCzDSu9IHsRrXuKs
74JV4UuFMkNQbFEJ/9vYplepri6cH1bdP6zxwPXvEfXK88pGFPKvA9nO3AvrBxstWnMw7/HywqubR4X6WL4oG0m8zzTBDV88wyxh
pX90i+CorhCku45JKkGTcMBLPI7rXqIHcr3EQN8vU/CdSvhdx0SfeuzVOGFq8MIPwBte2UpHCkHLi65uiWdS81OQ+nmfL1Kq+S0k
w2hf9HvL/geXPC8yac2BqmjXfUCte0r/EhChtQ/4PaV+FVg05hCmtqbXdmc4iq4ceJ9tJT1VvUUD6ubCpRdiAkyxnSf+UF9/B9tU
zaU4FJm9qrccK7wEHcSrPGbmGBIU7RWU8o2rR8IKLPeh4lAY4qX0qdiiVyl60IULz9U2mGJfvoI5RA+rOryD7TbBY/ZmOUsvL2lP
ZNGaTWa1kUN9Rv1PYTXcg/8u/l6s15p1TPDf/6P3mA3hPmP6z0Q12aLqBNu8GqFMQ7pGB/ENRTNbuwNFo2hvZ6IQsXSIxsxCbhtZ
XLcMqQ0kL8NW/FhdMg7ej9MRspaI09gfLFWzcwq2GBQ9LUSisuEXwYGPNSoxqBCLNao6t8zHMq2q281ysUqrNqBJNtbq1NY0zMQG
P7Vp9dKxyU+dD7Gp+FJvEkvHH5/qfzeSYbEXhWnNZrZ0yB29LQBLETxyR18KDyP3iR3dWHK8jJFxmMDI5/AiJyNv32K9drTMxMmI
iehO1BDLSZA13OuIEtBBkrTHFuqfc5kUcjBGP4G3VFKfd3a3s5JK0nx4NpOXvA/o7UPK8JuknL1O4fp+GmuLgPVenOtppeLXxfmU
48iz6KXgiF44p1Uw7WPOcIlbeW4bFEwb8KaKY5z5ZgXTR5ih4sgS6zsKpveRq2JjFlRMI4G1ofICoNLUpEJH2uZ+okX9S5RViml4
dzdOPRpmqDfxLvbryD8VX4sFrr0N8TQUpWGyHybiGi3HZ0q3VAFqHfLZ9rPQw9ckuIKB93xd4S1bGagVhxLFzJiAa6RPwzZhJba1
YhTRQ26c6BeqrzuhDN+zqfJ4qZR5l1iNoz44U+RI38rdBt6ttfTslBBVT69GcOOg8kgb5kstHocrEj2MAonGijRN9CtWlk+EaxEc
lZ2bav5Lc4YNQJg6AFsG3DMAeywVB+CwX8UBGFNxAG7dMwAxFbu45z0DcLDi1+UVBqDaUN8BOM/q9Q5AHJdKGYBPfWW2TxUH40pT
f2BdpG6cLIxHQQ0fUrMbx/x86Ig0zCIyi8nEejd5VoTPuvJTVWnORT9XgiVqL/6LGeQS90Keit/BGZk/6vky1lLJx/mhRsVJytLu
32ADrpiUstr9mO1dcF32muqIfYrVKo4qczdVR3IydkqvW+9tGc6cpPmdtcxvJEMn6gIsamayNI8/eD/Nwpdqmz9WnVjsmviOenkW
cBru4wufEz6EoPE3GZfLj4lvtR6bfp57HWU3TkKuesa0QNUt6ghETto6vFmEvvoLmfiBElSLrgUZBySezSkvPDklkigY5hCzBT4h
rSIl2K2SfqH/LxQ/4TRhnkceZiLhHyQa+xBzYlAqiY8x2eiG9AnswyuUJDY3quNCYxoG14RafqEDrmMfvxSQawvfDftvz3KVnH4v
RJ6c13jPmQ1RYuyKNK0kE5hz8irft9gRKhvtmO5vEuRj/AQb7XKINX8HP9/SNhFVKeenX+ornHdj5dlYl47WxFiKkzNNYxO8C+S5
mup4CgNoldf9vx9PBd91q/M6Dvtf8jmxG/I913zO8/ec9qmp6guIJHOkuQlyhIWUhc2yrUVayhYPKRoCufzrSHxFtFEsXvE4gKYM
fIHXmZeUz6xNjp6MIspm3+qhQEukyTmst27jV7icSxpaEDXBVNpfqCUaDX4lt5Zdl7yK7jSB3YpsERdxz2M70RZHIHXGW6TJRX2W
WBvFOk3eYSK9dQc1RbpoxC20aYapRPRdse515Y5nBf49htksNBFtt+F5kTgMu7Y52NOMrhhboFwWVUNpwWHea7ZU7vTh4So4S34d
o55YloCzZMcMPE3CvxJipkFIEe89mjsKq7P7mAWMCLzEXeFhGZ5uXCeFK60PbgVTb9yRR6LlSIzIdCvvTkJu47y8WWThQQ/OeE/m
MVZp3rDgdxyleFyhJmNPR3dOpCDal+dVptnYwgnTdZbLcFG8oFghmtLSVVCFaekNkyy9kyrnlUs3q/8PeImvTbRd9gDRdsygqNzy
diRG5pyeHdKvMEdlzWI7V5PV+JhI8510PZtTPT3pdRzSKu1Ia28tUT2R8+FU/f1EASlQ3/P8w2uTGK2LPotsa1/KoUpIhiN41lt+
jfB6ijAeW70Ou0GeM6q7ltpY01U/JFXLuOv1TRvPegaqhPYreaXLQwJWe4kXcMR7bu7mvBmpEgH5PlKPqbBRjOFPHJoz2ED5vY37
0f6J395a+MV7SrroDOUiXLkYVy7KlYtz9SJduVhXLtrVi3flIl65mFcv6pWLe+UiX73YVy766WK2NkBr8Q9nt20vlom7wQ/+rl9e
pmFacwifjtoNcD6sDs1iFOJuB0nMxM068Z7CplLQS1WInnZlxvKb7tN83R9gv1WFBroPSv9Fj7JL4Ua4TVqfR2k7fLFRE6r3Czx9
lxklVdLPsy5oZeULzCB332CNMchIdaclFdhSEsKk5wS4Fkp7RjUxWrocUDU3xHWBomafL2VPuIqqZUju9g+xv2O4H+ms9p3ijq03
7CuwpZ6++uhC2Fs7eK4v8uzUZmeONflfujx7sMZiskQjSW3/n8DB81IdN6cZGb5wildxIoC5CQqfj6r0bAEmM8wnzABkUjSKRcF8
VI3GJYHPo3E0inzSxWLYn+dHwfBKkcPyOZ/k017+SSELf3Lemm4kMvF+o7qLrtlyDsTp1KdM3WpYsbdLeHjX9Z1mYLuc54eUPZmS
oVwvedNm4GuZr8Zd7O0SFtZ1XSfqLz3z3YjqJ95yZO0fqmPv+1Sn67sY/cfg0JPW/K+bMjieM7aux+hmbs+8WFPnH4DRC8SFXFg+
Rh9hlfKdZfRFiLujyRVSFwhPcGge55AQY+p4ChhNE1S+RENP2Qq/af4ue4phNLJ+WnrTUXyY7Xh9ZEctpSqltndjAyIeu4W+U/EK
Z94Baw+gvNzt9niAY8mqDicd9l5yz8IWZfmsfhdfd40MrDdw6yB6RDlJPk1Uc95la9mPGwfoDWQJYF3W85iV6U9DJ+PFenwl78it
6MT57OIvCT4Q5fsqMdFu+cLgr8WsC8xET51SBmCS2lEtPJ6EWFOHE8DohWJnteRg9FHZ1csqDIBP6kLhyjTnYHRLj2dWHdP9x9gA
CMGtX+BlomFJtoLtTRNVG86cjhh6aUoLU+RDJ3GMHb94KLiPKGTcqTzHzSW1xAtS35n5B2HA1BuOtIUmNicPcu772FRKj4uyPGXD
/dEQ71QX4I1o3OFlXsA0hcPTmPknoV5j0Vn8cN0P1xVZSJD/5UcPi38Ezyd/3RO8H37vL39cI4rCWTJOxgb2vqPP8PKrr5Dpb1js
WNQpt7SvxM86UpuKdM10nIwWeYK2YGOAyH/jB0zVyLLFrpK2Kp8+1tIeKs9OhY6BKv+mme6X1LpibuBdtd7KFzBH49PFv/8nQmMM
M0YjyZhwx35lJNEjh0qKN1dnynGcK8err/CHyMnaaODO42GRU1Fomxcb1DUNg6IhXjf9KFwbIzBL0Zit4hq5C9YpfbRBzOH22PzP
pfBF7H9NweUS+sDXuc70dcxWfl284Lb3oyblWNbQ2PpbFIXOB3+U6n8Z8UfkM7G3sDJZPmYfjC99UmVev4sYdZ8biQ2MLfegOIze
lFYsc2d135HnylzfnK9eJvP/hR33j04cuez+L+17ihS/BwZqjAF8psy87lgVjQvsHcjqaCDnmcqsSdzbTNHIl008U6GpvxUbNcZA
I3XYfNv20744vz5uubntQGJdQ1S3tQ/tgLyXH4qjccIH1edbOwq28lr1zV4+BfnOPwoX90xqV0lfZwEuXxdsPMPrjD+WY725viMF
UEhACJkgrPZ74jEi+z4l/rV8/xEblPN0YXk3bjl/JspTaGJaOfbxqdFeOh3GY8SfhG3k26cFGBGDG+zMGXgNIzSZWFjVdP8BYAS9
yuUuXMv64sVkR/7m2PEYYSKjydgU54WEL2MJnZJ/inESbeglLGawCftuKi0O4m+sXuWaNJxIn2sL5YvLYTY5xck+GfVpDx4g0WNz
arivi2U8zJ79gfonH+vhVB+EPgjmUiEKJWOo0XCXezM24TKLvkUD2sUmv7YAbIQDbalEb7ArlXbYxQ7PvZgN0Rh7mZu4tfUL5vUc
wvwrtkA6nE6787WU7A7nJ/5ewa6V9CbaVcZpoSdz+yOOmmDCs8IJGu5O/sQTQZR++HM5V5KQzZRvlSu/THgfpgPTiOhJYIeQvCv4
n8pEerg7iHckfSY80nWLrU0p8By7SglK5q/nYwqtTelzLOIl+3mujcMp6dSYBuQpLqxmHnwiYcgVT65b+FloC2a2c+Twv894G9/p
aBSO+xN1caVHccfRR1Q508X/FsJ4EXFMEHNDj3whH4+PaI/8k55kdyw9IrxNXVina6642OlzI2/xKEwiinae5ZpblOFPE7jcrE8H
637KFMLWKj/4uPoedCuu2JS7qK5Q3ykyr1EjBdZ07lVg9UN4TJmlwA9aBZdul603EtsjUhR7uZYKS5XXYWOt3SR6zSGdjvS8SzEP
h7iekaifc6RE3e3KM8COZZOVnlXvCGtFq9Z5rWCtJZDXU/PzVPu3YgLwWUrhsHbh/o3GOCw4NMduBUh3Yy/RrfpGB7lbYzjg3BAs
gCOR911gp2uIF5mHKa+W2ypOH5VhMwU0gPQQBHtcvcXTwf1SHqqy6o7jW4PWoot8AiP+yg9v8/Dy/IP8oRQz+Fx8z/Cr+a0i6wuY
ogyUdMkNUUAf5TFNDU9pb3GQH5UlRYxLk33nLH+Z+296Mk8m8V187j0MhyrH85GYyGuPOco9Y0weO/MlDXfnf8f+XorYO0UfDy7f
IIfsL7amrBwWa4gcfGT4Oq/LAI4eJ/Y+aLR0eHd3tjN1aT3qUaHg/wA6VVVI
`;

function readGlyphs() {
  const data = inflateSync(Buffer.from(atlas, "base64"));
  const glyphs = new Map<string, {
    advance: number; left: number; top: number; width: number; rows: number; alpha: Buffer;
  }>();
  let offset = 0;
  for (let character = 32; character <= 126; character++) {
    const advance = data.readUInt8(offset);
    const left = data.readInt8(offset + 1);
    const top = data.readInt8(offset + 2);
    const width = data.readUInt8(offset + 3);
    const rows = data.readUInt8(offset + 4);
    offset += 5;
    const alpha = data.subarray(offset, offset + width * rows);
    offset += width * rows;
    glyphs.set(String.fromCharCode(character), { advance, left, top, width, rows, alpha });
  }
  return glyphs;
}

export const chartGlyphs = readGlyphs();
