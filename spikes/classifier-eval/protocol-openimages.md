# Protocol (written 2026-12-23, before any model was run on this image set)

Data: Open Images V7 validation+test, human-verified image-level labels and human-drawn boxes. Mapping: `scripts/mapping.py`; texts: `scripts/texts.py`; seeds in the scripts. Known before this protocol: the published results on the 120-image and Taiwan sets. Not known: any model output on these images.

Pools
- main: 190 per class, 12 classes, one label each; at most 3 photos per Flickr author over all pools. Class-balanced: NOT a home library.
- ambiguous: 200 random images whose human evidence fits two or more classes. Scored only as "answer outside every human-supported class".
- random: 200 uniform random images of the two splits, unlabelled for this purpose. Used for the accept share and stage-1/VLM disagreement only.

Split (main): by image, stratified by class, half tuning / half held-out, seed 20261224; all photos of one author stay in one half.

Home weights (an ASSUMPTION, not measured), percent: people 32, documents 14, food 10, landscape 8, other 6, pets 6, travel 6, events 6, architecture 4, plants 4, art 2, transport 2.

What is scored
- Final outcome per photo = the repo's `decide()` on stored SigLIP2 cosines and stored VLM answers. The shipped VLM prompt is unchanged in every candidate (SigLIP2 texts are treated as separate from the descriptions the VLM reads).
- accuracy = final category (a suggestion waiting for review counts; no category = "other") equals the human label. Travel vs architecture/landscape is also reported leniently, as a sensitivity check only.
- auto-wrong = decision "accepted" and category differs from the label, share of all photos.
- VLM share = photos not accepted by stage 1. ms per photo = stage-1 ms + VLM share x mean VLM ms.
- Intervals: bootstrap, 10,000 resamples of photos stratified by class, seed 7, percentile 95%; differences are paired.

Families (one finalist each is chosen on the tuning half)
- F0 today: shipped texts, T 0.02, tau 0.90, margin 0.15. No choice.
- FV every photo to the VLM (reference). No choice.
- F1 shipped texts, new routing. F2 several descriptions averaged (`DEFINITION` 11 classes; the same + other; the earlier `CURATED` + other). When "other" wins, the photo goes to the VLM.
  Routing grid: (a) T in {.02,.015,.0125,.01,.0091,.005} x tau in {.80,.85,.90,.95,.98,.99} x margin {.15}; (b) cosine gap >= g, g in .010...080 step .002; (c) per-class gap: for each class the smallest g of the same grid with tuning precision >= .97 on >= 15 accepted, else that class is never accepted.
- F3 linear head: multinomial logistic regression (12 classes) on unit SigLIP2 image vectors, tuning half only; C in {1,3,10,30,100,300} by 5-fold author-grouped out-of-fold log-loss; accept when max probability >= tau, tau in .50...99 step .01, or per-class tau (same .97/15 rule), judged on OUT-OF-FOLD predictions; refit on the whole tuning half for the held-out half. "other" winning goes to the VLM.
- Not selected, reported only: the app's own example-photo path (prototypes, T .05, tau .80) with 10 tuning photos per class, 20 draws.

The one selection metric (tuning half): the smallest home-weighted VLM share among settings where auto-wrong minus today's has (i) point estimate <= 0 under home weights and (ii) one-sided 95% upper bound <= +1.0 pp class-balanced. No setting passes -> the family has no finalist.

Held-out half: scored once, all finalists together. A finalist is recommended only if, under BOTH weightings: 95% upper bound of the auto-wrong difference <= +1.5 pp; 95% lower bound of the accuracy difference >= -2.0 pp; and home-weighted VLM share falls by >= 20 points.

Label audit: random 100 of main (seed 4242), judged from sheets without the human label and before any model output. Labels are never changed.

Addendum (2026-12-23 19:42, before any tuning or scoring; the VLM was still running): out-of-domain check on the earlier Taiwan set (C:\t\clf-eval\tw, stored vectors and stored VLM answers, nothing re-run). Its category-tree labels are not trusted, so finalists are reported there only as (a) share accepted by stage 1, (b) disagreement with the VLM among accepted photos that have a VLM answer, (c) for the 90 iNaturalist photos (species identified by people): accepted, and accepted as something other than animals. Not used for choosing. It does not change the gate.
