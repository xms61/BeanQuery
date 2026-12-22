# Bag state and rating

The library's toasts say which bags to portion or taste today. On a bag's page the user sets its state (Sealed, Open, Frozen, Finished) and rates it; the phase, the toasts and the library follow.

## Sub-features
- `toast-portion`: "Open, portion and freeze" from the portion day while the bag is sealed; "Done: frozen" freezes the bag from the library.
- `toast-mid-peak`: "Mid-peak check today" on its day and the two after; "Dismiss" clears it for that bag.
- `state-set`: the state select and "Set state" on the bag's page.
- `state-frozen`: a frozen bag's phase is "Frozen" from then on, never "Past peak".
- `rating-save`: rating, "Would buy again" and notes save together.

## How to get to it (user POV)
- The toasts on the library (`/`).
- A bag's page (`/bags/<id>`): click its coffee in the library. The rating is at `#rating`, which "Rate it" on a mid-peak toast opens.

## Driving it with the built-in browser
Preconditions:
- Signed in at the seeded baseline, on the day of the seed: no state or rating changed yet.

- **Toasts.** On `/`, `[...document.querySelectorAll('.toast')].map(t => t.innerText)` gives three: "Open, portion and freeze" for Ethiopia Sasaba and for Peru La Danta, and "Mid-peak check today" for Peru La Danta.
- **Freeze from a toast.** `find` "Done: frozen" and click the first. Back on `/`, Ethiopia Sasaba's toast is gone, its phase is "Frozen", and two toasts are left.
- **Freeze from the bag's page.** Navigate to `/bags/4` (Panama - Audaura). `find` `combobox "Sealed"`, `form_input` it to `frozen`, then click "Set state". The page says "Frozen on" with today's date next to the button, and the plan card reads "Frozen", "Frozen on <today> (+14). Brew from frozen any time."
- **Filter.** Navigate to `/?phase=frozen`. The list is exactly those two bags.
- **Rate.** On `/bags/4`, `find` `combobox "Not rated"` and `form_input` it to `4.5`, `combobox "Not decided"` to `Yes`, and "Your notes" to a sentence, then click "Save rating and notes". The address ends in `#rating`, the three fields keep their values, and the state is still Frozen.
- **Confirm.** Read the rows back from the database (the skill's Evidence section): bags 1 and 4 have `state` `frozen` and `frozen_on` today; bag 4 has `rating` 4.5, `rebuy` 1 and the note.

## Gotchas
- `frozen_on` is the day the state was set, in the account's time zone. Setting Frozen again later keeps the first date.
- A frozen bag still gets its mid-peak check, since that check is done with a frozen tube.
- The three rating fields are one form: saving with one of them empty clears it.
