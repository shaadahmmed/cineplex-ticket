# Center Seat for Star Cineplex

A Chrome / Chromium Manifest V3 extension that watches one movie at a time and tries to hold adjacent seats in your preferred part of the hall. The site handles sign-in, verification, checkout and payment.

**Updating an unpacked installation** — Open `brave://extensions` or `chrome://extensions` and click **Reload** on Center Seat. The next check uses the saved watch. Watches created before version 1.4 keep their seat choices and use **All formats**. Stop and restart the watch to choose a specific format.

## Install and use

1. In Chrome 116 or later, open `chrome://extensions`, turn on **Developer mode** and select **Load unpacked**. Choose the [extension](extension/) directory containing `manifest.json`. If using the ZIP, extract it first and select the extracted directory. No build or npm install is needed.
2. Sign in on [Star Cineplex](https://starcineplex.com/). Open a movie page such as [Dune Part Three](https://starcineplex.com/movies/dune-part-three) and open **Center Seat** from the extensions menu.
3. Leave **Earliest available** selected or choose an exact date. Select one or more time periods in Dhaka time. Choose **All formats**, **2D** or **3D**. A specific format applies to both automatic holds and suggested seats. Center Seat remembers it for the same movie.
4. Under **Theaters & halls**, select individual halls in your preferred order across theaters. Selecting a theater adds its remaining halls. Open **Priority order** and use the arrows to move any hall up or down. Enter 1–10 seats and the maximum **total** ticket price in taka. The site may impose a lower limit for a show. Review any additional fees at checkout.
5. Open **Seat preferences** and tick one or more options in the order you want to try them. The numbers show their priority when totals are equal. Uncheck and reselect an option to move it down. **Any seats together** always comes last.
6. Click **Test sound**, then **Start watching**. Keep Chrome running and your computer awake. You can close the popup and the original movie tab. Reopen the extension to check progress or stop watching.
7. When seats match, the extension opens the official booking tab. Keep that tab open through any waiting room and complete any verification the site requests. The extension checks the listed format, seats and prices before selecting seats and continuing to checkout. **Pay before the hold expires.** A hold alone does not issue tickets.

## Waiting room and sale times

- If the availability service reports a future opening time and no seats match yet, Center Seat shows the earliest reported opening in Dhaka time and keeps checking on the minute. A scheduled sale alone does not put you in a queue.
- If Star Cineplex puts the extension’s booking tab in a waiting room, the popup shows the site’s countdown or queue position when available. The tab stays open without refreshing. The usual seat-map timeout pauses while the site displays the waiting room. Admission and any security checks are controlled by Star Cineplex.
- After admission, the extension verifies the seats again. If they have sold it resumes watching. A change in format or price, or a refusal by the site, requires your attention. **Stop watching** cancels automatic selection and leaves the site tab open.

## Matching and alerts

- Morning runs until noon, noon from 12 pm to 3 pm, afternoon from 3 pm to 6 pm, and evening from 6 pm onward. Each boundary starts the next period.
- An exact date excludes every other day. Otherwise, the earliest date with an eligible group wins. On that date, the extension checks cheaper shows first and compares the actual ticket totals for eligible groups across your selected halls. It picks the lowest total within budget. For equal totals, the extension prefers your highest-ranked eligible hall, then your highest-ranked seat choice, then the earlier showtime. Watches saved before version 1.3 treat all halls equally until you save a hall order.
- You can change **Theaters & halls** or **Seat preferences** during an active watch. **Apply & check now** starts a fresh search with the new choices and can immediately trigger a hold. If another group is shown outside your preferences, it is only a suggestion.
- Every choice keeps your group together without crossing aisles. The extension skips unavailable seats, wheelchair spaces, incomplete pairs, unknown prices and over-budget groups. It uses the complete layout to locate the center, so sold seats never shift the target.

| Seat preference | Eligible groups |
| --- | --- |
| Middle row · center seats | Most central adjacent group in the middle row, or either middle row in an even-sized hall. Default for new watches. |
| Last row · center seats | Most central adjacent group in the back row. |
| Center seats · any row | Most central group in each row, favoring rows near the middle. |
| Near the center | Group midpoint and row within the middle half of the hall in each direction. |
| Middle row · any seats | Any adjacent group in the middle row or rows. |
| Last row · any seats | Any adjacent group in the back row. |
| Front row · center seats | Most central adjacent group in the row nearest the screen. |
| Next to an aisle | A group with one end beside a marked aisle or a gap between seat blocks. |
| Any seats together | Any qualifying group in the hall, favoring seats closer to the center at the same price. |

- The extension checks immediately, then at the start of each minute. If you start at 10:33:33, the next checks are scheduled for 10:34:00, 10:35:00 and so on. [Chrome can delay alarms during sleep](https://developer.chrome.com/docs/extensions/reference/api/alarms#device-sleep). Checks use the same public catalog and availability data as the site, so there is no page refresh.
- A descending tone sounds on the first unsuccessful search. Repeated misses stay quiet. A rising chime means the extension verified the selected seats and price. Look for **Seats held** or check the site to confirm the reservation before paying. If the chime cannot start, the extension requests a system notification with sound. Browser and system sound settings apply.
- If a security check, sign-in, price change, or uncertain hold needs your attention, review the booking tab. The extension stops to avoid a second reservation. Stopping a watch leaves existing holds and payments under the site's control.

## Privacy and limitations

The extension asks for access to `starcineplex.com` and its public data provider `api.kichole.com`. Public reads omit credentials. The booking script uses the site's own controls in the tab opened for your watch. It checks the site's checkout record locally to confirm the show, exact seat IDs and expiry. It stores preferences and watch status in Chrome's local extension storage. It does not store login credentials or card information, or submit payment.

Site changes can affect seat selection or confirmation. Seats can also sell between a check and a hold. Confirm the final total, location, showtime and tickets on the website.

## Development

Run `npm test` with Node 22+ for the planner and API tests. Run `npm ci` then `npm run test:browser` to exercise the extension in an isolated Chromium profile with simulated inventory, waiting room and checkout. Set `CHROMIUM` to your browser executable if it is outside `/usr/bin/chromium`. Set `WAIT_FOR_ALARM=1` to verify a real alarm on the next minute and a queue lasting longer than the 30-second seat-map timeout. The browser tests block external DNS and make no real reservations.
