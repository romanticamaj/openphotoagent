n=2360 suspects=126 uploaders=472 licence={'CC BY': 1734, 'CC0': 434, 'PD': 192} source={'commons': 2270, 'inaturalist': 90}

| label | n | suspect | direct, not suspect | uploaders |
|---|---|---|---|---|
| people | 196 | 17 | 85 | 78 |
| landscape | 198 | 10 | 134 | 52 |
| food | 200 | 8 | 90 | 79 |
| pets | 200 | 13 | 186 | 68 |
| documents | 193 | 2 | 134 | 69 |
| travel | 177 | 8 | 18 | 47 |
| events | 198 | 4 | 122 | 37 |
| architecture | 200 | 2 | 116 | 54 |
| plants | 200 | 6 | 142 | 68 |
| transport | 199 | 24 | 136 | 69 |
| art | 199 | 17 | 128 | 53 |
| other | 200 | 15 | 157 | 60 |

## stage 1 (all)

| texts | top-1 all | top-1 11 real | AUROC p1 / margin / gap | p1 right p10/50/90 | p1 wrong p10/50/90 |
|---|---|---|---|---|---|
| shipped | 44.2% | 48.2% | 0.708 / 0.705 / 0.699 | 0.31 / 0.53 / 0.78 | 0.25 / 0.38 / 0.62 |
| curated5 | 48.3% | 52.8% | 0.691 / 0.698 / 0.698 | 0.32 / 0.52 / 0.78 | 0.25 / 0.40 / 0.65 |
| curated5+other | 48.6% | 51.6% | 0.675 / 0.686 / 0.688 | 0.30 / 0.49 / 0.76 | 0.24 / 0.38 / 0.63 |

per class, shipped: label n recall | predicted precision | most common answers
- people: n=196 recall=56.1% | predicted=423 precision=26.0% | {'people': 110, 'art': 20, 'documents': 19, 'events': 15}
- landscape: n=198 recall=60.6% | predicted=239 precision=50.2% | {'landscape': 120, 'travel': 44, 'people': 10, 'transport': 8}
- food: n=200 recall=71.5% | predicted=185 precision=77.3% | {'food': 143, 'art': 17, 'people': 15, 'events': 6}
- pets: n=200 recall=67.5% | predicted=145 precision=93.1% | {'pets': 135, 'people': 37, 'events': 7, 'plants': 6}
- documents: n=193 recall=42.5% | predicted=161 precision=50.9% | {'documents': 82, 'art': 32, 'food': 20, 'travel': 19}
- travel: n=177 recall=25.4% | predicted=324 precision=13.9% | {'travel': 45, 'landscape': 44, 'people': 26, 'art': 17}
- events: n=198 recall=33.8% | predicted=160 precision=41.9% | {'people': 81, 'events': 67, 'art': 16, 'transport': 13}
- architecture: n=200 recall=34.5% | predicted=188 precision=36.7% | {'architecture': 69, 'travel': 40, 'people': 31, 'events': 16}
- plants: n=200 recall=35.0% | predicted=99 precision=70.7% | {'plants': 70, 'travel': 27, 'art': 21, 'landscape': 19}
- transport: n=199 recall=44.2% | predicted=170 precision=51.8% | {'transport': 88, 'people': 33, 'travel': 31, 'landscape': 16}
- art: n=199 recall=56.8% | predicted=266 precision=42.5% | {'art': 113, 'travel': 26, 'people': 17, 'events': 17}
- other: n=200 recall=0.0% | predicted=0 precision=— | {'travel': 64, 'architecture': 35, 'people': 27, 'documents': 20}

per class, curated5: label n recall | predicted precision | most common answers
- people: n=196 recall=56.1% | predicted=264 precision=41.7% | {'people': 110, 'events': 30, 'travel': 28, 'architecture': 15}
- landscape: n=198 recall=40.4% | predicted=135 precision=59.3% | {'travel': 92, 'landscape': 80, 'plants': 7, 'art': 6}
- food: n=200 recall=71.0% | predicted=164 precision=86.6% | {'food': 142, 'art': 15, 'travel': 13, 'people': 9}
- pets: n=200 recall=75.0% | predicted=161 precision=93.2% | {'pets': 150, 'plants': 27, 'people': 9, 'events': 5}
- documents: n=193 recall=57.0% | predicted=157 precision=70.1% | {'documents': 110, 'people': 21, 'architecture': 16, 'art': 12}
- travel: n=177 recall=42.4% | predicted=481 precision=15.6% | {'travel': 75, 'landscape': 23, 'architecture': 20, 'plants': 15}
- events: n=198 recall=58.6% | predicted=224 precision=51.8% | {'events': 116, 'people': 40, 'travel': 20, 'art': 10}
- architecture: n=200 recall=40.0% | predicted=293 precision=27.3% | {'architecture': 80, 'travel': 68, 'events': 16, 'people': 15}
- plants: n=200 recall=38.5% | predicted=138 precision=55.8% | {'plants': 77, 'travel': 36, 'architecture': 28, 'people': 19}
- transport: n=199 recall=52.8% | predicted=164 precision=64.0% | {'transport': 105, 'travel': 25, 'architecture': 20, 'documents': 14}
- art: n=199 recall=48.2% | predicted=179 precision=53.6% | {'art': 96, 'travel': 55, 'architecture': 15, 'people': 12}
- other: n=200 recall=0.0% | predicted=0 precision=— | {'architecture': 82, 'travel': 52, 'transport': 23, 'documents': 14}

per class, curated5+other: label n recall | predicted precision | most common answers
- people: n=196 recall=56.1% | predicted=259 precision=42.5% | {'people': 110, 'events': 30, 'travel': 28, 'architecture': 15}
- landscape: n=198 recall=39.9% | predicted=134 precision=59.0% | {'travel': 92, 'landscape': 79, 'other': 6, 'plants': 6}
- food: n=200 recall=70.0% | predicted=162 precision=86.4% | {'food': 140, 'travel': 13, 'art': 11, 'people': 9}
- pets: n=200 recall=74.0% | predicted=158 precision=93.7% | {'pets': 148, 'plants': 27, 'people': 8, 'events': 5}
- documents: n=193 recall=52.8% | predicted=142 precision=71.8% | {'documents': 102, 'people': 19, 'architecture': 15, 'other': 14}
- travel: n=177 recall=42.4% | predicted=476 precision=15.8% | {'travel': 75, 'landscape': 23, 'architecture': 20, 'plants': 15}
- events: n=198 recall=58.6% | predicted=222 precision=52.3% | {'events': 116, 'people': 39, 'travel': 20, 'art': 10}
- architecture: n=200 recall=40.0% | predicted=281 precision=28.5% | {'architecture': 80, 'travel': 68, 'events': 16, 'people': 15}
- plants: n=200 recall=38.5% | predicted=134 precision=57.5% | {'plants': 77, 'travel': 36, 'architecture': 28, 'people': 19}
- transport: n=199 recall=51.8% | predicted=157 precision=65.6% | {'transport': 103, 'travel': 25, 'architecture': 20, 'documents': 14}
- art: n=199 recall=42.2% | predicted=147 precision=57.1% | {'art': 84, 'travel': 55, 'architecture': 14, 'other': 14}
- other: n=200 recall=17.0% | predicted=88 precision=38.6% | {'architecture': 73, 'travel': 47, 'other': 34, 'transport': 19}

## stage 1 (no_suspects)

| texts | top-1 all | top-1 11 real | AUROC p1 / margin / gap | p1 right p10/50/90 | p1 wrong p10/50/90 |
|---|---|---|---|---|---|
| shipped | 43.7% | 47.7% | 0.712 / 0.709 / 0.703 | 0.31 / 0.52 / 0.78 | 0.25 / 0.38 / 0.61 |
| curated5 | 48.5% | 52.9% | 0.700 / 0.704 / 0.703 | 0.32 / 0.53 / 0.79 | 0.25 / 0.40 / 0.64 |
| curated5+other | 49.1% | 51.9% | 0.679 / 0.690 / 0.691 | 0.30 / 0.50 / 0.76 | 0.24 / 0.38 / 0.62 |

per class, shipped: label n recall | predicted precision | most common answers
- people: n=179 recall=53.1% | predicted=396 precision=24.0% | {'people': 95, 'art': 20, 'documents': 18, 'events': 15}
- landscape: n=188 recall=61.7% | predicted=233 precision=49.8% | {'landscape': 116, 'travel': 40, 'people': 9, 'transport': 8}
- food: n=192 recall=74.0% | predicted=184 precision=77.2% | {'food': 142, 'people': 15, 'art': 12, 'events': 6}
- pets: n=187 recall=65.8% | predicted=133 precision=92.5% | {'pets': 123, 'people': 36, 'events': 7, 'plants': 6}
- documents: n=191 recall=41.9% | predicted=141 precision=56.7% | {'documents': 80, 'art': 32, 'food': 20, 'travel': 19}
- travel: n=169 recall=23.7% | predicted=309 precision=12.9% | {'landscape': 44, 'travel': 40, 'people': 26, 'art': 16}
- events: n=194 recall=34.0% | predicted=159 precision=41.5% | {'people': 79, 'events': 66, 'art': 16, 'transport': 12}
- architecture: n=198 recall=34.3% | predicted=183 precision=37.2% | {'architecture': 68, 'travel': 39, 'people': 31, 'events': 16}
- plants: n=194 recall=36.1% | predicted=99 precision=70.7% | {'plants': 70, 'travel': 26, 'art': 20, 'landscape': 19}
- transport: n=175 recall=45.1% | predicted=153 precision=51.6% | {'transport': 79, 'travel': 31, 'people': 30, 'landscape': 16}
- art: n=182 recall=53.8% | predicted=244 precision=40.2% | {'art': 98, 'travel': 26, 'people': 17, 'events': 17}
- other: n=185 recall=0.0% | predicted=0 precision=— | {'travel': 60, 'architecture': 32, 'people': 25, 'documents': 19}

per class, curated5: label n recall | predicted precision | most common answers
- people: n=179 recall=53.6% | predicted=244 precision=39.3% | {'people': 96, 'events': 28, 'travel': 28, 'architecture': 14}
- landscape: n=188 recall=39.9% | predicted=126 precision=59.5% | {'travel': 89, 'landscape': 75, 'plants': 6, 'art': 6}
- food: n=192 recall=73.4% | predicted=163 precision=86.5% | {'food': 141, 'travel': 13, 'art': 10, 'people': 9}
- pets: n=187 recall=74.9% | predicted=151 precision=92.7% | {'pets': 140, 'plants': 24, 'people': 9, 'events': 5}
- documents: n=191 recall=57.1% | predicted=137 precision=79.6% | {'documents': 109, 'people': 20, 'architecture': 16, 'art': 12}
- travel: n=169 recall=43.8% | predicted=470 precision=15.7% | {'travel': 74, 'landscape': 21, 'architecture': 18, 'plants': 15}
- events: n=194 recall=57.7% | predicted=216 precision=51.9% | {'events': 112, 'people': 40, 'travel': 20, 'art': 10}
- architecture: n=198 recall=40.4% | predicted=280 precision=28.6% | {'architecture': 80, 'travel': 66, 'events': 16, 'people': 15}
- plants: n=194 recall=39.7% | predicted=134 precision=57.5% | {'plants': 77, 'travel': 34, 'architecture': 28, 'people': 17}
- transport: n=175 recall=55.4% | predicted=154 precision=63.0% | {'transport': 97, 'travel': 25, 'architecture': 20, 'people': 12}
- art: n=182 recall=45.1% | predicted=159 precision=51.6% | {'art': 82, 'travel': 54, 'architecture': 15, 'people': 11}
- other: n=185 recall=0.0% | predicted=0 precision=— | {'architecture': 72, 'travel': 50, 'transport': 21, 'documents': 13}

per class, curated5+other: label n recall | predicted precision | most common answers
- people: n=179 recall=53.6% | predicted=239 precision=40.2% | {'people': 96, 'events': 28, 'travel': 28, 'architecture': 14}
- landscape: n=188 recall=39.4% | predicted=125 precision=59.2% | {'travel': 89, 'landscape': 74, 'other': 6, 'transport': 6}
- food: n=192 recall=72.4% | predicted=161 precision=86.3% | {'food': 139, 'travel': 13, 'people': 9, 'art': 8}
- pets: n=187 recall=74.3% | predicted=149 precision=93.3% | {'pets': 139, 'plants': 24, 'people': 8, 'events': 5}
- documents: n=191 recall=52.9% | predicted=122 precision=82.8% | {'documents': 101, 'people': 18, 'architecture': 15, 'other': 14}
- travel: n=169 recall=43.8% | predicted=465 precision=15.9% | {'travel': 74, 'landscape': 21, 'architecture': 18, 'plants': 15}
- events: n=194 recall=57.7% | predicted=214 precision=52.3% | {'events': 112, 'people': 39, 'travel': 20, 'art': 10}
- architecture: n=198 recall=40.4% | predicted=269 precision=29.7% | {'architecture': 80, 'travel': 66, 'events': 16, 'people': 15}
- plants: n=194 recall=39.7% | predicted=130 precision=59.2% | {'plants': 77, 'travel': 34, 'architecture': 28, 'people': 17}
- transport: n=175 recall=54.3% | predicted=147 precision=64.6% | {'transport': 95, 'travel': 25, 'architecture': 20, 'people': 12}
- art: n=182 recall=42.3% | predicted=136 precision=56.6% | {'art': 77, 'travel': 54, 'architecture': 14, 'people': 11}
- other: n=185 recall=17.8% | predicted=77 precision=42.9% | {'architecture': 64, 'travel': 45, 'other': 33, 'transport': 17}

## stage 1 (direct_no_suspects)

| texts | top-1 all | top-1 11 real | AUROC p1 / margin / gap | p1 right p10/50/90 | p1 wrong p10/50/90 |
|---|---|---|---|---|---|
| shipped | 49.8% | 55.8% | 0.760 / 0.752 / 0.744 | 0.32 / 0.54 / 0.80 | 0.24 / 0.36 / 0.57 |
| curated5 | 53.9% | 60.5% | 0.727 / 0.730 / 0.728 | 0.33 / 0.53 / 0.80 | 0.25 / 0.39 / 0.63 |
| curated5+other | 55.6% | 59.9% | 0.693 / 0.705 / 0.707 | 0.30 / 0.50 / 0.76 | 0.24 / 0.38 / 0.62 |

per class, shipped: label n recall | predicted precision | most common answers
- people: n=85 recall=67.1% | predicted=236 precision=24.2% | {'people': 57, 'documents': 11, 'events': 9, 'art': 6}
- landscape: n=134 recall=67.9% | predicted=139 precision=65.5% | {'landscape': 91, 'travel': 31, 'people': 3, 'transport': 3}
- food: n=90 recall=87.8% | predicted=110 precision=71.8% | {'food': 79, 'art': 3, 'travel': 2, 'events': 2}
- pets: n=186 recall=66.1% | predicted=127 precision=96.9% | {'pets': 123, 'people': 36, 'events': 6, 'plants': 6}
- documents: n=134 recall=52.2% | predicted=105 precision=66.7% | {'documents': 70, 'art': 19, 'food': 19, 'travel': 16}
- travel: n=18 recall=33.3% | predicted=200 precision=3.0% | {'travel': 6, 'landscape': 3, 'transport': 2, 'people': 2}
- events: n=122 recall=38.5% | predicted=90 precision=52.2% | {'people': 52, 'events': 47, 'transport': 10, 'architecture': 4}
- architecture: n=116 recall=39.7% | predicted=113 precision=40.7% | {'architecture': 46, 'travel': 27, 'people': 13, 'transport': 7}
- plants: n=142 recall=41.5% | predicted=78 precision=75.6% | {'plants': 59, 'travel': 17, 'people': 14, 'landscape': 13}
- transport: n=136 recall=47.8% | predicted=107 precision=60.7% | {'transport': 65, 'travel': 27, 'people': 19, 'landscape': 11}
- art: n=128 recall=60.9% | predicted=143 precision=54.5% | {'art': 78, 'travel': 18, 'people': 14, 'architecture': 8}
- other: n=157 recall=0.0% | predicted=0 precision=— | {'travel': 54, 'architecture': 29, 'people': 22, 'transport': 10}

per class, curated5: label n recall | predicted precision | most common answers
- people: n=85 recall=65.9% | predicted=145 precision=38.6% | {'people': 56, 'events': 14, 'travel': 11, 'documents': 2}
- landscape: n=134 recall=45.5% | predicted=82 precision=74.4% | {'travel': 62, 'landscape': 61, 'plants': 4, 'transport': 3}
- food: n=90 recall=88.9% | predicted=95 precision=84.2% | {'food': 80, 'people': 3, 'art': 2, 'events': 2}
- pets: n=186 recall=75.3% | predicted=143 precision=97.9% | {'pets': 140, 'plants': 24, 'people': 9, 'travel': 5}
- documents: n=134 recall=71.6% | predicted=113 precision=85.0% | {'documents': 96, 'food': 9, 'architecture': 8, 'travel': 7}
- travel: n=18 recall=61.1% | predicted=270 precision=4.1% | {'travel': 11, 'landscape': 2, 'food': 2, 'plants': 2}
- events: n=122 recall=60.7% | predicted=119 precision=62.2% | {'events': 74, 'people': 34, 'architecture': 5, 'travel': 5}
- architecture: n=116 recall=43.1% | predicted=175 precision=28.6% | {'architecture': 50, 'travel': 42, 'people': 9, 'events': 4}
- plants: n=142 recall=45.1% | predicted=102 precision=62.7% | {'plants': 64, 'travel': 22, 'architecture': 19, 'people': 16}
- transport: n=136 recall=60.3% | predicted=108 precision=75.9% | {'transport': 82, 'travel': 22, 'architecture': 15, 'landscape': 7}
- art: n=128 recall=52.3% | predicted=96 precision=69.8% | {'art': 67, 'travel': 39, 'architecture': 14, 'plants': 2}
- other: n=157 recall=0.0% | predicted=0 precision=— | {'architecture': 58, 'travel': 43, 'transport': 15, 'documents': 12}

per class, curated5+other: label n recall | predicted precision | most common answers
- people: n=85 recall=65.9% | predicted=141 precision=39.7% | {'people': 56, 'events': 14, 'travel': 11, 'documents': 2}
- landscape: n=134 recall=45.5% | predicted=82 precision=74.4% | {'travel': 62, 'landscape': 61, 'plants': 4, 'transport': 3}
- food: n=90 recall=87.8% | predicted=94 precision=84.0% | {'food': 79, 'other': 4, 'people': 3, 'events': 2}
- pets: n=186 recall=74.7% | predicted=142 precision=97.9% | {'pets': 139, 'plants': 24, 'people': 8, 'travel': 5}
- documents: n=134 recall=67.9% | predicted=102 precision=89.2% | {'documents': 91, 'other': 9, 'food': 9, 'architecture': 8}
- travel: n=18 recall=61.1% | predicted=265 precision=4.2% | {'travel': 11, 'landscape': 2, 'food': 2, 'plants': 2}
- events: n=122 recall=60.7% | predicted=117 precision=63.2% | {'events': 74, 'people': 34, 'architecture': 5, 'travel': 5}
- architecture: n=116 recall=43.1% | predicted=166 precision=30.1% | {'architecture': 50, 'travel': 42, 'people': 9, 'events': 4}
- plants: n=142 recall=45.1% | predicted=99 precision=64.6% | {'plants': 64, 'travel': 22, 'architecture': 19, 'people': 16}
- transport: n=136 recall=59.6% | predicted=103 precision=78.6% | {'transport': 81, 'travel': 22, 'architecture': 15, 'landscape': 7}
- art: n=128 recall=52.3% | predicted=86 precision=77.9% | {'art': 67, 'travel': 39, 'architecture': 13, 'plants': 2}
- other: n=157 recall=20.4% | predicted=51 precision=62.7% | {'architecture': 51, 'travel': 38, 'other': 32, 'transport': 11}

## rules (all)

### fixed rules, whole set

| rule | accepted | share | wrong | wrong share [Wilson 95%] | uploader bootstrap 95% | splits: share med [p5,p95] | splits <=2% | splits upper<=5% | wrong by true label |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule (p1>=0.90, margin>=0.15) | 22 | 0.9% | 12 | 54.5% [34.7%, 73.1%] | [0.0%, 83.3%] | 0.8% [0.3%, 1.6%] | 24% | 0% | {'transport': 10, 'events': 1, 'travel': 1} |
| shipped texts, p1>=0.80 | 119 | 5.0% | 32 | 26.9% [19.7%, 35.5%] | [11.7%, 43.4%] | 5.0% [3.8%, 6.3%] | 0% | 0% | {'transport': 15, 'travel': 6, 'plants': 4, 'events': 3, 'food': 3, 'other': 1} |
| shipped texts, p1>=0.95 | 8 | 0.3% | 6 | 75.0% [40.9%, 92.9%] | [0.0%, 100.0%] | 0.2% [0.0%, 0.7%] | 40% | 0% | {'transport': 6} |
| shipped texts, p1>=0.99 | 0 | 0.0% | 0 | — [—, —] | — | 0.0% [0.0%, 0.0%] | 0% | 0% | {} |
| shipped texts, margin>=0.50 | 467 | 19.8% | 120 | 25.7% [21.9%, 29.8%] | [18.0%, 33.4%] | 20.0% [17.9%, 21.9%] | 0% | 0% | {'travel': 21, 'transport': 20, 'events': 15, 'plants': 15, 'documents': 10, 'food': 8, 'art': 7, 'pets': 7, 'other': 6, 'people': 5, 'architecture': 3, 'landscape': 3} |
| shipped texts, margin>=0.80 | 55 | 2.3% | 17 | 30.9% [20.3%, 44.0%] | [4.1%, 56.7%] | 2.3% [1.4%, 3.3%] | 7% | 0% | {'transport': 12, 'travel': 2, 'events': 1, 'food': 1, 'plants': 1} |
| shipped texts, margin>=0.95 | 7 | 0.3% | 6 | 85.7% [48.7%, 97.4%] | [0.0%, 100.0%] | 0.1% [0.0%, 0.6%] | 26% | 0% | {'transport': 6} |
| shipped texts, cosine gap>=0.03 | 549 | 23.3% | 168 | 30.6% [26.9%, 34.6%] | [23.7%, 37.0%] | 23.5% [21.5%, 25.2%] | 0% | 0% | {'travel': 25, 'transport': 23, 'plants': 21, 'events': 18, 'other': 13, 'people': 13, 'documents': 12, 'architecture': 10, 'food': 9, 'pets': 9, 'art': 8, 'landscape': 7} |
| shipped texts, cosine gap>=0.05 | 118 | 5.0% | 30 | 25.4% [18.4%, 34.0%] | [9.6%, 42.7%] | 4.9% [3.9%, 6.3%] | 0% | 0% | {'transport': 14, 'travel': 5, 'events': 3, 'plants': 3, 'art': 2, 'food': 2, 'other': 1} |
| shipped texts, cosine gap>=0.07 | 19 | 0.8% | 10 | 52.6% [31.7%, 72.7%] | [0.0%, 87.0%] | 0.7% [0.2%, 1.4%] | 24% | 0% | {'transport': 9, 'events': 1} |
| five sentences, cosine gap>=0.029 (from the 120-image set) | 697 | 29.5% | 200 | 28.7% [25.5%, 32.2%] | [22.7%, 34.4%] | 29.5% [27.0%, 31.8%] | 0% | 0% | {'transport': 30, 'landscape': 29, 'plants': 22, 'art': 21, 'other': 19, 'architecture': 18, 'travel': 17, 'people': 14, 'documents': 12, 'food': 7, 'events': 6, 'pets': 5} |
| five sentences + other, cosine gap>=0.036 (from the 120-image set) | 434 | 18.4% | 119 | 27.4% [23.4%, 31.8%] | [20.9%, 35.1%] | 18.4% [16.4%, 20.4%] | 0% | 0% | {'landscape': 21, 'transport': 20, 'art': 17, 'plants': 12, 'travel': 12, 'architecture': 8, 'documents': 6, 'other': 6, 'events': 5, 'people': 5, 'pets': 4, 'food': 3} |
| five sentences + other, cosine gap>=0.05 | 178 | 7.5% | 40 | 22.5% [17.0%, 29.1%] | [11.7%, 34.8%] | 7.5% [6.1%, 9.1%] | 0% | 0% | {'transport': 13, 'landscape': 9, 'art': 4, 'plants': 4, 'documents': 3, 'people': 2, 'architecture': 1, 'events': 1, 'food': 1, 'other': 1, 'travel': 1} |
| five sentences + other, cosine gap>=0.07 | 18 | 0.8% | 7 | 38.9% [20.3%, 61.4%] | [0.0%, 72.4%] | 0.7% [0.3%, 1.3%] | 53% | 0% | {'transport': 7} |

### thresholds chosen on the calibration half, reported on the held-out half (200 splits)

| rule | first split: params | accepted/held | wrong [Wilson 95%] | share med [p5,p95] | wrong share med (p95) | pooled | splits <=2% | splits upper<=5% | both |
|---|---|---|---|---|---|---|---|---|---|
| shipped texts, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 45.5% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 45.5% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 40.3% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 35.7% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.3% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.3% | 0% | 0% | 0% |
| five sentences + other, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 63/1182 (5.3%) | 5 = 7.9% [3.4%, 17.3%] | 5.0% [1.3%, 9.0%] | 9.8% (25.4%) | 13.6% | 11% | 0% | 0% |
| shipped texts, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 46/1182 (3.9%) | 2 = 4.3% [1.2%, 14.5%] | 3.7% [0.0%, 8.0%] | 6.2% (28.8%) | 11.7% | 4% | 0% | 0% |

## rules (no_suspects)

### fixed rules, whole set

| rule | accepted | share | wrong | wrong share [Wilson 95%] | uploader bootstrap 95% | splits: share med [p5,p95] | splits <=2% | splits upper<=5% | wrong by true label |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule (p1>=0.90, margin>=0.15) | 12 | 0.5% | 2 | 16.7% [4.7%, 44.8%] | [0.0%, 50.0%] | 0.5% [0.2%, 0.8%] | 46% | 0% | {'events': 1, 'travel': 1} |
| shipped texts, p1>=0.80 | 104 | 4.7% | 20 | 19.2% [12.8%, 27.8%] | [10.3%, 29.9%] | 4.6% [3.6%, 5.7%] | 0% | 0% | {'travel': 6, 'plants': 4, 'events': 3, 'food': 3, 'transport': 3, 'other': 1} |
| shipped texts, p1>=0.95 | 2 | 0.1% | 0 | 0.0% [0.0%, 65.8%] | [0.0%, 0.0%] | 0.1% [0.0%, 0.2%] | 76% | 0% | {} |
| shipped texts, p1>=0.99 | 0 | 0.0% | 0 | — [—, —] | — | 0.0% [0.0%, 0.0%] | 0% | 0% | {} |
| shipped texts, margin>=0.50 | 436 | 19.5% | 107 | 24.5% [20.7%, 28.8%] | [17.8%, 32.4%] | 19.3% [17.3%, 21.5%] | 0% | 0% | {'travel': 21, 'events': 15, 'plants': 15, 'documents': 10, 'transport': 8, 'art': 7, 'food': 7, 'pets': 7, 'other': 6, 'people': 5, 'architecture': 3, 'landscape': 3} |
| shipped texts, margin>=0.80 | 43 | 1.9% | 6 | 14.0% [6.6%, 27.3%] | [0.0%, 30.2%] | 1.9% [1.3%, 2.5%] | 11% | 0% | {'travel': 2, 'events': 1, 'food': 1, 'plants': 1, 'transport': 1} |
| shipped texts, margin>=0.95 | 1 | 0.0% | 0 | 0.0% [0.0%, 79.3%] | [0.0%, 0.0%] | 0.0% [0.0%, 0.1%] | 48% | 0% | {} |
| shipped texts, cosine gap>=0.03 | 514 | 23.0% | 152 | 29.6% [25.8%, 33.7%] | [23.4%, 36.0%] | 22.9% [21.1%, 25.0%] | 0% | 0% | {'travel': 25, 'plants': 21, 'events': 17, 'other': 13, 'people': 13, 'documents': 12, 'transport': 11, 'architecture': 10, 'pets': 9, 'art': 8, 'food': 8, 'landscape': 5} |
| shipped texts, cosine gap>=0.05 | 104 | 4.7% | 19 | 18.3% [12.0%, 26.8%] | [8.6%, 31.3%] | 4.6% [3.4%, 5.7%] | 0% | 0% | {'travel': 5, 'events': 3, 'plants': 3, 'transport': 3, 'art': 2, 'food': 2, 'other': 1} |
| shipped texts, cosine gap>=0.07 | 10 | 0.4% | 1 | 10.0% [1.8%, 40.4%] | [0.0%, 50.0%] | 0.4% [0.1%, 0.8%] | 44% | 0% | {'events': 1} |
| five sentences, cosine gap>=0.029 (from the 120-image set) | 666 | 29.8% | 185 | 27.8% [24.5%, 31.3%] | [21.9%, 33.2%] | 29.7% [27.3%, 32.4%] | 0% | 0% | {'landscape': 27, 'art': 21, 'plants': 21, 'other': 19, 'architecture': 18, 'transport': 18, 'travel': 17, 'people': 14, 'documents': 12, 'food': 7, 'events': 6, 'pets': 5} |
| five sentences + other, cosine gap>=0.036 (from the 120-image set) | 409 | 18.3% | 105 | 25.7% [21.7%, 30.1%] | [19.7%, 32.1%] | 18.3% [16.1%, 20.2%] | 0% | 0% | {'landscape': 20, 'art': 17, 'travel': 12, 'plants': 11, 'architecture': 8, 'transport': 8, 'documents': 6, 'other': 6, 'events': 5, 'people': 5, 'pets': 4, 'food': 3} |
| five sentences + other, cosine gap>=0.05 | 164 | 7.3% | 28 | 17.1% [12.1%, 23.6%] | [10.3%, 24.0%] | 7.3% [5.9%, 8.5%] | 0% | 0% | {'landscape': 9, 'art': 4, 'plants': 4, 'documents': 3, 'people': 2, 'architecture': 1, 'events': 1, 'food': 1, 'other': 1, 'transport': 1, 'travel': 1} |
| five sentences + other, cosine gap>=0.07 | 11 | 0.5% | 0 | 0.0% [0.0%, 25.9%] | [0.0%, 0.0%] | 0.5% [0.3%, 0.7%] | 100% | 0% | {} |

### thresholds chosen on the calibration half, reported on the held-out half (200 splits)

| rule | first split: params | accepted/held | wrong [Wilson 95%] | share med [p5,p95] | wrong share med (p95) | pooled | splits <=2% | splits upper<=5% | both |
|---|---|---|---|---|---|---|---|---|---|
| shipped texts, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 25.9% | 0% | 0% | 0% |
| shipped texts, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 25.9% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.8% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.8% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 23.5% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 27.5% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 21.6% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 25.0% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.1%] | 0.0% (0.6%) | 14.2% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.1%] | 0.0% (0.6%) | 14.1% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.1% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1112 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.1% | 0% | 0% | 0% |
| five sentences + other, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 44/1112 (4.0%) | 2 = 4.5% [1.3%, 15.1%] | 5.4% [2.2%, 9.8%] | 7.1% (15.0%) | 8.1% | 12% | 0% | 0% |
| shipped texts, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 42/1112 (3.8%) | 3 = 7.1% [2.5%, 19.0%] | 3.5% [0.0%, 7.4%] | 7.1% (22.2%) | 8.6% | 2% | 0% | 0% |

## rules (direct_no_suspects)

### fixed rules, whole set

| rule | accepted | share | wrong | wrong share [Wilson 95%] | uploader bootstrap 95% | splits: share med [p5,p95] | splits <=2% | splits upper<=5% | wrong by true label |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule (p1>=0.90, margin>=0.15) | 9 | 0.6% | 0 | 0.0% [0.0%, 29.9%] | [0.0%, 0.0%] | 0.7% [0.3%, 1.1%] | 100% | 0% | {} |
| shipped texts, p1>=0.80 | 84 | 5.8% | 9 | 10.7% [5.7%, 19.1%] | [4.2%, 19.2%] | 5.7% [4.3%, 7.3%] | 0% | 0% | {'transport': 3, 'food': 2, 'events': 1, 'other': 1, 'plants': 1, 'travel': 1} |
| shipped texts, p1>=0.95 | 2 | 0.1% | 0 | 0.0% [0.0%, 65.8%] | [0.0%, 0.0%] | 0.1% [0.0%, 0.3%] | 75% | 0% | {} |
| shipped texts, p1>=0.99 | 0 | 0.0% | 0 | — [—, —] | — | 0.0% [0.0%, 0.0%] | 0% | 0% | {} |
| shipped texts, margin>=0.50 | 304 | 21.0% | 44 | 14.5% [11.0%, 18.9%] | [9.2%, 20.1%] | 20.8% [18.2%, 23.9%] | 0% | 0% | {'events': 7, 'pets': 7, 'plants': 6, 'transport': 6, 'art': 4, 'other': 4, 'documents': 3, 'food': 2, 'people': 2, 'travel': 2, 'architecture': 1} |
| shipped texts, margin>=0.80 | 36 | 2.5% | 2 | 5.6% [1.5%, 18.1%] | [0.0%, 13.9%] | 2.5% [1.5%, 3.4%] | 25% | 0% | {'food': 1, 'transport': 1} |
| shipped texts, margin>=0.95 | 1 | 0.1% | 0 | 0.0% [0.0%, 79.3%] | [0.0%, 0.0%] | 0.1% [0.0%, 0.1%] | 52% | 0% | {} |
| shipped texts, cosine gap>=0.03 | 350 | 24.2% | 63 | 18.0% [14.3%, 22.4%] | [12.7%, 23.4%] | 24.2% [21.8%, 26.8%] | 0% | 0% | {'pets': 9, 'plants': 8, 'transport': 8, 'events': 7, 'other': 7, 'architecture': 5, 'art': 5, 'people': 4, 'documents': 3, 'travel': 3, 'food': 2, 'landscape': 2} |
| shipped texts, cosine gap>=0.05 | 89 | 6.1% | 10 | 11.2% [6.2%, 19.5%] | [4.4%, 20.2%] | 6.1% [4.6%, 7.4%] | 0% | 0% | {'transport': 3, 'art': 2, 'events': 1, 'food': 1, 'other': 1, 'plants': 1, 'travel': 1} |
| shipped texts, cosine gap>=0.07 | 9 | 0.6% | 0 | 0.0% [0.0%, 29.9%] | [0.0%, 0.0%] | 0.7% [0.1%, 1.1%] | 98% | 0% | {} |
| five sentences, cosine gap>=0.029 (from the 120-image set) | 466 | 32.2% | 101 | 21.7% [18.2%, 25.6%] | [16.2%, 26.6%] | 32.1% [29.3%, 34.7%] | 0% | 0% | {'art': 17, 'transport': 16, 'landscape': 15, 'other': 15, 'architecture': 9, 'plants': 8, 'documents': 6, 'pets': 5, 'events': 3, 'travel': 3, 'food': 2, 'people': 2} |
| five sentences + other, cosine gap>=0.036 (from the 120-image set) | 290 | 20.0% | 59 | 20.3% [16.1%, 25.4%] | [14.3%, 26.8%] | 19.9% [17.4%, 22.4%] | 0% | 0% | {'art': 14, 'landscape': 14, 'transport': 7, 'architecture': 5, 'other': 5, 'pets': 4, 'documents': 3, 'plants': 3, 'events': 2, 'travel': 2} |
| five sentences + other, cosine gap>=0.05 | 123 | 8.5% | 16 | 13.0% [8.2%, 20.1%] | [5.9%, 20.9%] | 8.6% [6.7%, 10.3%] | 0% | 0% | {'landscape': 7, 'art': 4, 'documents': 2, 'architecture': 1, 'other': 1, 'transport': 1} |
| five sentences + other, cosine gap>=0.07 | 10 | 0.7% | 0 | 0.0% [0.0%, 27.8%] | [0.0%, 0.0%] | 0.7% [0.3%, 1.1%] | 100% | 0% | {} |

### thresholds chosen on the calibration half, reported on the held-out half (200 splits)

| rule | first split: params | accepted/held | wrong [Wilson 95%] | share med [p5,p95] | wrong share med (p95) | pooled | splits <=2% | splits upper<=5% | both |
|---|---|---|---|---|---|---|---|---|---|
| shipped texts, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.2% | 0% | 0% | 0% |
| shipped texts, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.2% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.1% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 16.1% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 15.4% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 15.4% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 21.8% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 21.8% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 20.2% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 21.0% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 4.6%] | 0.0% (11.1%) | 11.1% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 4.6%] | 0.0% (11.1%) | 11.1% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 15.9% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/699 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 15.9% | 0% | 0% | 0% |
| five sentences + other, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 140/699 (20.0%) | 12 = 8.6% [5.0%, 14.4%] | 15.3% [9.3%, 24.1%] | 4.2% (9.5%) | 5.0% | 18% | 1% | 1% |
| shipped texts, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 92/699 (13.2%) | 7 = 7.6% [3.7%, 14.9%] | 10.7% [6.5%, 16.2%] | 3.8% (9.5%) | 4.4% | 32% | 0% | 0% |

## rules (all_lenient_travel_architecture)

### fixed rules, whole set

| rule | accepted | share | wrong | wrong share [Wilson 95%] | uploader bootstrap 95% | splits: share med [p5,p95] | splits <=2% | splits upper<=5% | wrong by true label |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule (p1>=0.90, margin>=0.15) | 22 | 0.9% | 12 | 54.5% [34.7%, 73.1%] | [0.0%, 83.3%] | 0.8% [0.3%, 1.6%] | 24% | 0% | {'transport': 10, 'events': 1, 'travel': 1} |
| shipped texts, p1>=0.80 | 119 | 5.0% | 32 | 26.9% [19.7%, 35.5%] | [11.7%, 43.4%] | 5.0% [3.8%, 6.3%] | 0% | 0% | {'transport': 15, 'travel': 6, 'plants': 4, 'events': 3, 'food': 3, 'other': 1} |
| shipped texts, p1>=0.95 | 8 | 0.3% | 6 | 75.0% [40.9%, 92.9%] | [0.0%, 100.0%] | 0.2% [0.0%, 0.7%] | 40% | 0% | {'transport': 6} |
| shipped texts, p1>=0.99 | 0 | 0.0% | 0 | — [—, —] | — | 0.0% [0.0%, 0.0%] | 0% | 0% | {} |
| shipped texts, margin>=0.50 | 467 | 19.8% | 120 | 25.7% [21.9%, 29.8%] | [18.0%, 33.4%] | 20.0% [17.9%, 21.9%] | 0% | 0% | {'travel': 21, 'transport': 20, 'events': 15, 'plants': 15, 'documents': 10, 'food': 8, 'art': 7, 'pets': 7, 'other': 6, 'people': 5, 'architecture': 3, 'landscape': 3} |
| shipped texts, margin>=0.80 | 55 | 2.3% | 17 | 30.9% [20.3%, 44.0%] | [4.1%, 56.7%] | 2.3% [1.4%, 3.3%] | 7% | 0% | {'transport': 12, 'travel': 2, 'events': 1, 'food': 1, 'plants': 1} |
| shipped texts, margin>=0.95 | 7 | 0.3% | 6 | 85.7% [48.7%, 97.4%] | [0.0%, 100.0%] | 0.1% [0.0%, 0.6%] | 26% | 0% | {'transport': 6} |
| shipped texts, cosine gap>=0.03 | 549 | 23.3% | 164 | 29.9% [26.2%, 33.8%] | [23.2%, 36.3%] | 23.5% [21.5%, 25.2%] | 0% | 0% | {'travel': 24, 'transport': 23, 'plants': 21, 'events': 18, 'other': 13, 'people': 13, 'documents': 12, 'food': 9, 'pets': 9, 'art': 8, 'architecture': 7, 'landscape': 7} |
| shipped texts, cosine gap>=0.05 | 118 | 5.0% | 30 | 25.4% [18.4%, 34.0%] | [9.6%, 42.7%] | 4.9% [3.9%, 6.3%] | 0% | 0% | {'transport': 14, 'travel': 5, 'events': 3, 'plants': 3, 'art': 2, 'food': 2, 'other': 1} |
| shipped texts, cosine gap>=0.07 | 19 | 0.8% | 10 | 52.6% [31.7%, 72.7%] | [0.0%, 87.0%] | 0.7% [0.2%, 1.4%] | 24% | 0% | {'transport': 9, 'events': 1} |
| five sentences, cosine gap>=0.029 (from the 120-image set) | 697 | 29.5% | 184 | 26.4% [23.3%, 29.8%] | [20.7%, 31.9%] | 29.5% [27.0%, 31.8%] | 0% | 0% | {'transport': 30, 'landscape': 29, 'plants': 22, 'art': 21, 'other': 19, 'people': 14, 'travel': 13, 'documents': 12, 'food': 7, 'architecture': 6, 'events': 6, 'pets': 5} |
| five sentences + other, cosine gap>=0.036 (from the 120-image set) | 434 | 18.4% | 113 | 26.0% [22.1%, 30.4%] | [19.5%, 33.6%] | 18.4% [16.4%, 20.4%] | 0% | 0% | {'landscape': 21, 'transport': 20, 'art': 17, 'plants': 12, 'travel': 11, 'documents': 6, 'other': 6, 'events': 5, 'people': 5, 'pets': 4, 'architecture': 3, 'food': 3} |
| five sentences + other, cosine gap>=0.05 | 178 | 7.5% | 40 | 22.5% [17.0%, 29.1%] | [11.7%, 34.8%] | 7.5% [6.1%, 9.1%] | 0% | 0% | {'transport': 13, 'landscape': 9, 'art': 4, 'plants': 4, 'documents': 3, 'people': 2, 'architecture': 1, 'events': 1, 'food': 1, 'other': 1, 'travel': 1} |
| five sentences + other, cosine gap>=0.07 | 18 | 0.8% | 7 | 38.9% [20.3%, 61.4%] | [0.0%, 72.4%] | 0.7% [0.3%, 1.3%] | 53% | 0% | {'transport': 7} |

### thresholds chosen on the calibration half, reported on the held-out half (200 splits)

| rule | first split: params | accepted/held | wrong [Wilson 95%] | share med [p5,p95] | wrong share med (p95) | pooled | splits <=2% | splits upper<=5% | both |
|---|---|---|---|---|---|---|---|---|---|
| shipped texts, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 45.5% | 0% | 0% | 0% |
| shipped texts, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 45.5% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 40.3% | 0% | 0% | 0% |
| five sentences, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 35.7% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 1% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, p1 chosen on calibration (<= 2% wrong there) | p1>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 1% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, margin chosen on calibration (<= 2% wrong there) | pm>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 0.0% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 1% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.3% | 0% | 0% | 0% |
| five sentences + other, cosine gap chosen on calibration (<= 2% wrong there) | gap>=inf | 0/1182 (0.0%) | 0 = — [—, —] | 0.0% [0.0%, 0.0%] | 0.0% (0.0%) | 30.3% | 0% | 0% | 0% |
| five sentences + other, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 63/1182 (5.3%) | 5 = 7.9% [3.4%, 17.3%] | 5.0% [1.3%, 9.0%] | 9.8% (25.4%) | 13.6% | 11% | 0% | 0% |
| shipped texts, per-class cosine gap chosen on calibration (<= 1% wrong there) | per-class gap | 46/1182 (3.9%) | 2 = 4.3% [1.2%, 14.5%] | 3.7% [0.0%, 8.0%] | 6.2% (28.8%) | 11.7% | 4% | 0% | 0% |

## cascade on the VLM subset

VLM latency {'median': 1099.418650032021, 'mean': 1103.1858418993781, 'p90': 1208.7687199818902}, SigLIP2 single 47 ms, errors 0, vram {'baseline_mib': 7224, 'peak_mib': 14225, 'delta_mib': 7001}, load 5.594000000040978
VLM alone 45.6% ['41.0%', '50.3%']; SigLIP2 top-1 same images 42.4%; both agree against the label: 110

### rules

| stage-1 rule | n | accuracy [Wilson 95%] | lenient | stage-1 accepted (wrong vs label; of those the VLM gives the same answer as stage 1) | VLM names another category [Wilson 95%] | to VLM | auto-accepted (wrong) [Wilson 95%] | review / other | s per 1,000 |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule | 432 | 45.4% [40.7%, 50.1%] | 47.5% | 5 (3; 3) | 0 [0.0%, 43.4%] | 98.8% | 381 (194) [45.9%, 55.9%] | 41 / 10 | 1137 |
| send everything to the VLM | 432 | 45.4% [40.7%, 50.1%] | 47.5% | 0 (0; 0) | 0 [—, —] | 100.0% | 381 (194) [45.9%, 55.9%] | 41 / 10 | 1150 |
| five sentences, gap>=0.029 | 432 | 45.8% [41.2%, 50.5%] | 47.9% | 127 (47; 34) | 21 [11.1%, 24.0%] | 70.6% | 389 (198) [45.9%, 55.8%] | 33 / 10 | 826 |
| five sentences + other, gap>=0.036 | 432 | 45.1% [40.5%, 49.9%] | 47.0% | 81 (29; 22) | 10 [6.8%, 21.3%] | 81.2% | 383 (197) [46.4%, 56.4%] | 39 / 10 | 943 |
| five sentences + other, gap>=0.05 | 432 | 45.4% [40.7%, 50.1%] | 47.5% | 37 (12; 12) | 0 [0.0%, 9.4%] | 91.4% | 381 (194) [45.9%, 55.9%] | 41 / 10 | 1055 |
| five sentences + other, gap>=0.07 | 432 | 45.4% [40.7%, 50.1%] | 47.5% | 5 (2; 2) | 0 [0.0%, 43.4%] | 98.8% | 381 (194) [45.9%, 55.9%] | 41 / 10 | 1137 |
| shipped texts, p1>=0.99 | 432 | 45.4% [40.7%, 50.1%] | 47.5% | 0 (0; 0) | 0 [—, —] | 100.0% | 381 (194) [45.9%, 55.9%] | 41 / 10 | 1150 |

### rules_no_suspects

| stage-1 rule | n | accuracy [Wilson 95%] | lenient | stage-1 accepted (wrong vs label; of those the VLM gives the same answer as stage 1) | VLM names another category [Wilson 95%] | to VLM | auto-accepted (wrong) [Wilson 95%] | review / other | s per 1,000 |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule | 411 | 46.2% [41.5%, 51.1%] | 48.2% | 2 (0; 0) | 0 [0.0%, 65.8%] | 99.5% | 362 (181) [44.9%, 55.1%] | 41 / 8 | 1145 |
| send everything to the VLM | 411 | 46.2% [41.5%, 51.1%] | 48.2% | 0 (0; 0) | 0 [—, —] | 100.0% | 362 (181) [44.9%, 55.1%] | 41 / 8 | 1150 |
| five sentences, gap>=0.029 | 411 | 46.7% [41.9%, 51.5%] | 48.7% | 122 (44; 31) | 21 [11.5%, 24.9%] | 70.3% | 370 (185) [44.9%, 55.1%] | 33 / 8 | 822 |
| five sentences + other, gap>=0.036 | 411 | 46.0% [41.2%, 50.8%] | 47.7% | 77 (26; 19) | 10 [7.2%, 22.3%] | 81.3% | 364 (184) [45.4%, 55.7%] | 39 / 8 | 943 |
| five sentences + other, gap>=0.05 | 411 | 46.2% [41.5%, 51.1%] | 48.2% | 34 (9; 9) | 0 [0.0%, 10.2%] | 91.7% | 362 (181) [44.9%, 55.1%] | 41 / 8 | 1059 |
| five sentences + other, gap>=0.07 | 411 | 46.2% [41.5%, 51.1%] | 48.2% | 3 (0; 0) | 0 [0.0%, 56.2%] | 99.3% | 362 (181) [44.9%, 55.1%] | 41 / 8 | 1142 |
| shipped texts, p1>=0.99 | 411 | 46.2% [41.5%, 51.1%] | 48.2% | 0 (0; 0) | 0 [—, —] | 100.0% | 362 (181) [44.9%, 55.1%] | 41 / 8 | 1150 |

### rules_direct_no_suspects

| stage-1 rule | n | accuracy [Wilson 95%] | lenient | stage-1 accepted (wrong vs label; of those the VLM gives the same answer as stage 1) | VLM names another category [Wilson 95%] | to VLM | auto-accepted (wrong) [Wilson 95%] | review / other | s per 1,000 |
|---|---|---|---|---|---|---|---|---|---|
| shipped rule | 258 | 55.8% [49.7%, 61.7%] | 56.6% | 2 (0; 0) | 0 [0.0%, 65.8%] | 99.2% | 228 (90) [33.4%, 45.9%] | 24 / 6 | 1141 |
| send everything to the VLM | 258 | 55.8% [49.7%, 61.7%] | 56.6% | 0 (0; 0) | 0 [—, —] | 100.0% | 228 (90) [33.4%, 45.9%] | 24 / 6 | 1150 |
| five sentences, gap>=0.029 | 258 | 55.0% [48.9%, 61.0%] | 55.8% | 84 (26; 18) | 12 [8.4%, 23.3%] | 67.4% | 232 (95) [34.8%, 47.4%] | 20 / 6 | 791 |
| five sentences + other, gap>=0.036 | 258 | 54.7% [48.6%, 60.6%] | 55.4% | 54 (16; 11) | 6 [5.2%, 22.2%] | 79.1% | 229 (94) [34.9%, 47.5%] | 23 / 6 | 919 |
| five sentences + other, gap>=0.05 | 258 | 55.8% [49.7%, 61.7%] | 56.6% | 24 (6; 6) | 0 [0.0%, 13.8%] | 90.7% | 228 (90) [33.4%, 45.9%] | 24 / 6 | 1047 |
| five sentences + other, gap>=0.07 | 258 | 55.8% [49.7%, 61.7%] | 56.6% | 3 (0; 0) | 0 [0.0%, 56.2%] | 98.8% | 228 (90) [33.4%, 45.9%] | 24 / 6 | 1137 |
| shipped texts, p1>=0.99 | 258 | 55.8% [49.7%, 61.7%] | 56.6% | 0 (0; 0) | 0 [—, —] | 100.0% | 228 (90) [33.4%, 45.9%] | 24 / 6 | 1150 |

per class (shipped rule): {"people": [10, 36], "landscape": [23, 36], "food": [29, 36], "pets": [24, 36], "documents": [12, 36], "travel": [5, 36], "events": [23, 36], "architecture": [13, 36], "plants": [12, 36], "transport": [19, 36], "art": [24, 36], "other": [2, 36]}
VLM answers by label: {"people": {"events": 17, "people": 10, "architecture": 5, "art": 1}, "landscape": {"landscape": 23, "architecture": 4, "travel": 4, "transport": 3}, "food": {"food": 29, "art": 3, "transport": 2, "people": 2}, "pets": {"pets": 24, "plants": 5, "events": 2, "architecture": 2}, "documents": {"documents": 12, "architecture": 5, "food": 5, "art": 4}, "travel": {"art": 7, "landscape": 7, "architecture": 6, "travel": 5}, "events": {"events": 23, "transport": 5, "architecture": 3, "people": 2}, "architecture": {"architecture": 13, "landscape": 7, "events": 6, "travel": 3}, "plants": {"plants": 12, "landscape": 6, "architecture": 5, "events": 5}, "transport": {"transport": 20, "people": 6, "documents": 3, "architecture": 3}, "art": {"art": 24, "architecture": 3, "events": 3, "landscape": 2}, "other": {"architecture": 19, "transport": 5, "travel": 3, "landscape": 2}}

## stage-1 accepts against the VLM answer (no label used)

| rule | accepted (share) | VLM names another category [Wilson 95%] | of which VLM says other | tree label differs | ...but VLM agrees with stage 1 | most common stage1->VLM |
|---|---|---|---|---|---|---|
| curated5+other gap>=0.036 | 434 (18.4%) | 48/434 = 11.1% [8.4%, 14.4%] | 0 | 119 | 82 | {'travel->landscape': 16, 'travel->architecture': 15, 'people->events': 6, 'travel->art': 5, 'travel->transport': 2, 'travel->people': 1, 'documents->travel': 1, 'documents->transport': 1} |
| curated5+other gap>=0.036 | direct, not suspect | 290 (12.3%) | 29/290 = 10.0% [7.1%, 14.0%] | 0 | 59 | 34 | {'travel->landscape': 12, 'travel->architecture': 6, 'travel->art': 4, 'people->events': 2, 'travel->transport': 2, 'travel->people': 1, 'documents->travel': 1, 'documents->transport': 1} |
| curated5+other gap>=0.04 | 337 (14.3%) | 32/337 = 9.5% [6.8%, 13.1%] | 0 | 87 | 63 | {'travel->landscape': 11, 'travel->architecture': 9, 'travel->art': 4, 'people->events': 4, 'documents->travel': 1, 'documents->transport': 1, 'travel->transport': 1, 'travel->plants': 1} |
| curated5+other gap>=0.04 | direct, not suspect | 231 (9.8%) | 20/231 = 8.7% [5.7%, 13.0%] | 0 | 44 | 27 | {'travel->landscape': 8, 'travel->architecture': 4, 'travel->art': 3, 'people->events': 2, 'documents->travel': 1, 'documents->transport': 1, 'travel->transport': 1} |
| curated5+other gap>=0.045 | 251 (10.6%) | 21/251 = 8.4% [5.5%, 12.5%] | 0 | 65 | 48 | {'travel->landscape': 8, 'people->events': 4, 'travel->architecture': 4, 'travel->art': 2, 'documents->transport': 1, 'travel->transport': 1, 'travel->plants': 1} |
| curated5+other gap>=0.045 | direct, not suspect | 176 (7.5%) | 15/176 = 8.5% [5.2%, 13.6%] | 0 | 32 | 19 | {'travel->landscape': 7, 'travel->architecture': 3, 'people->events': 2, 'travel->art': 1, 'documents->transport': 1, 'travel->transport': 1} |
| curated5+other gap>=0.05 | 178 (7.5%) | 8/178 = 4.5% [2.3%, 8.6%] | 0 | 40 | 33 | {'travel->architecture': 3, 'travel->landscape': 3, 'people->events': 1, 'documents->transport': 1} |
| curated5+other gap>=0.05 | direct, not suspect | 123 (5.2%) | 6/123 = 4.9% [2.3%, 10.2%] | 0 | 16 | 11 | {'travel->landscape': 3, 'travel->architecture': 2, 'documents->transport': 1} |
| curated5+other gap>=0.055 | 114 (4.8%) | 2/114 = 1.8% [0.5%, 6.2%] | 0 | 26 | 24 | {'travel->architecture': 1, 'travel->landscape': 1} |
| curated5+other gap>=0.055 | direct, not suspect | 77 (3.3%) | 2/77 = 2.6% [0.7%, 9.0%] | 0 | 10 | 8 | {'travel->architecture': 1, 'travel->landscape': 1} |
| curated5+other gap>=0.06 | 68 (2.9%) | 1/68 = 1.5% [0.3%, 7.9%] | 0 | 13 | 12 | {'travel->landscape': 1} |
| curated5+other gap>=0.06 | direct, not suspect | 46 (1.9%) | 1/46 = 2.2% [0.4%, 11.3%] | 0 | 3 | 2 | {'travel->landscape': 1} |
| curated5+other gap>=0.07 | 18 (0.8%) | 0/18 = 0.0% [0.0%, 17.6%] | 0 | 7 | 7 | {} |
| curated5+other gap>=0.07 | direct, not suspect | 10 (0.4%) | 0/10 = 0.0% [0.0%, 27.8%] | 0 | 0 | 0 | {} |
| curated5 gap>=0.029 | 697 (29.5%) | 89/697 = 12.8% [10.5%, 15.5%] | 2 | 200 | 136 | {'travel->landscape': 24, 'travel->architecture': 23, 'people->events': 9, 'travel->art': 8, 'travel->transport': 8, 'documents->transport': 3, 'pets->people': 3, 'documents->other': 2} |
| curated5 gap>=0.029 | direct, not suspect | 466 (19.7%) | 55/466 = 11.8% [9.2%, 15.0%] | 2 | 101 | 59 | {'travel->landscape': 17, 'travel->architecture': 8, 'travel->art': 6, 'travel->transport': 6, 'documents->transport': 3, 'people->events': 3, 'pets->people': 3, 'documents->other': 2} |
| curated5 gap>=0.04 | 376 (15.9%) | 33/376 = 8.8% [6.3%, 12.1%] | 1 | 95 | 70 | {'travel->landscape': 11, 'travel->architecture': 9, 'travel->art': 4, 'people->events': 4, 'documents->travel': 1, 'documents->transport': 1, 'documents->other': 1, 'travel->transport': 1} |
| curated5 gap>=0.04 | direct, not suspect | 261 (11.1%) | 21/261 = 8.0% [5.3%, 12.0%] | 1 | 46 | 28 | {'travel->landscape': 8, 'travel->architecture': 4, 'travel->art': 3, 'people->events': 2, 'documents->travel': 1, 'documents->transport': 1, 'documents->other': 1, 'travel->transport': 1} |
| curated5 gap>=0.05 | 205 (8.7%) | 8/205 = 3.9% [2.0%, 7.5%] | 0 | 44 | 37 | {'travel->architecture': 3, 'travel->landscape': 3, 'people->events': 1, 'documents->transport': 1} |
| curated5 gap>=0.05 | direct, not suspect | 143 (6.1%) | 6/143 = 4.2% [1.9%, 8.9%] | 0 | 17 | 12 | {'travel->landscape': 3, 'travel->architecture': 2, 'documents->transport': 1} |
| curated5 gap>=0.06 | 97 (4.1%) | 1/97 = 1.0% [0.2%, 5.6%] | 0 | 19 | 18 | {'travel->landscape': 1} |
| curated5 gap>=0.06 | direct, not suspect | 65 (2.8%) | 1/65 = 1.5% [0.3%, 8.2%] | 0 | 4 | 3 | {'travel->landscape': 1} |
| shipped gap>=0.05 | 118 (5.0%) | 3/118 = 2.5% [0.9%, 7.2%] | 0 | 30 | 28 | {'people->events': 2, 'people->travel': 1} |
| shipped gap>=0.05 | direct, not suspect | 89 (3.8%) | 1/89 = 1.1% [0.2%, 6.1%] | 0 | 10 | 10 | {'people->events': 1} |
| shipped gap>=0.06 | 54 (2.3%) | 0/54 = 0.0% [0.0%, 6.6%] | 0 | 18 | 18 | {} |
| shipped gap>=0.06 | direct, not suspect | 36 (1.5%) | 0/36 = 0.0% [0.0%, 9.6%] | 0 | 2 | 2 | {} |
| shipped gap>=0.07 | 19 (0.8%) | 0/19 = 0.0% [0.0%, 16.8%] | 0 | 10 | 10 | {} |
| shipped gap>=0.07 | direct, not suspect | 9 (0.4%) | 0/9 = 0.0% [0.0%, 29.9%] | 0 | 0 | 0 | {} |
| shipped p1>=0.8 | 119 (5.0%) | 3/119 = 2.5% [0.9%, 7.2%] | 0 | 32 | 30 | {'people->events': 2, 'people->travel': 1} |
| shipped p1>=0.8 | direct, not suspect | 84 (3.6%) | 1/84 = 1.2% [0.2%, 6.4%] | 0 | 9 | 9 | {'people->events': 1} |
| shipped p1>=0.85 | 51 (2.2%) | 0/51 = 0.0% [0.0%, 7.0%] | 0 | 17 | 17 | {} |
| shipped p1>=0.85 | direct, not suspect | 32 (1.4%) | 0/32 = 0.0% [0.0%, 10.7%] | 0 | 2 | 2 | {} |
| shipped p1>=0.9 | 22 (0.9%) | 0/22 = 0.0% [0.0%, 14.9%] | 0 | 12 | 12 | {} |
| shipped p1>=0.9 | direct, not suspect | 9 (0.4%) | 0/9 = 0.0% [0.0%, 29.9%] | 0 | 0 | 0 | {} |