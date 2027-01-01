---
name: yelp
description: Search Yelp on Android, filter results, compare locations, read business details or popular dishes, and explore map pins.
keywords: [yelp, restaurants, reviews, rating, price, hours, popular dishes, map, filters]
platform: android
app_package: com.yelp.android
author: natasha-tullos
---

# Yelp

Open with `phone_open({app: "com.yelp.android"})`. If the lock screen appears, ask the user to unlock the phone.

## First launch
Dismiss the location explainer with “OK, I understand”. For a named city, decline location and notifications using the exact permission label from the screen (“Don’t allow” may use a curly apostrophe). Tap “Skip” on Welcome. If the tree is blank, use a screenshot to locate Skip near the top right. Stay signed out.

## Search
- Target HomeSearchBar by resource ID when available. Its prompt rotates. If needed, tap the left side of the bar. If a category opens, return to search.
- Type in the focused field. Keep the city if correct. After a refresh, use a fresh selector instead of an old ref.
- For one business, select its suggestion by address if the name also matches the input. For comparisons, use the requested branch or the first numbered match under All Results. Skip sponsored cards and report each branch address from Info.

## Filters and results
- Use Filters when quick chips lack labels. Choose the requested price and Open Now, then Search. Report “Open at” with the time shown.
- Read the first numbered result in the sheet. If the filter bar covers it, tap by business name. If needed, drag the sheet up slightly.

## Map
“Change to list view” means the map is already open. Drag the sheet down to expose pins. Try the pin’s content description if text lookup fails. Read the selected card after it settles. Use “Change to list view” to return. Back leaves the search.

## Details
If the title is blank or wrong, wait briefly and read again. Prefer the numeric rating beside the review count over rounded accessibility labels. Read hours and price from the header. For Popular Dishes, follow carousel order, swiping left as needed. Use dish review counts, not photo counts.

Keep lookups read only. Avoid account actions, calls, orders, reservations and permission changes beyond the prompts above.
