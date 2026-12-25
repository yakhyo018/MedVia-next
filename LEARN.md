# LEARN — MedVia-next

Why each mechanism exists, the trade-offs, and interview questions with answers. One section per
milestone (F0 …). Written after each milestone, in English.

## F0 — Skeleton (2026-10-12)

### 1. Where the access token lives

**Problem.** The API gives a 15-minute access token and keeps a refresh token in an httpOnly
cookie (`medvia_rt`). nestar-next kept its token in `localStorage` and decoded it with
`jwt-decode` for the profile.

**Alternatives.** `localStorage` (survives reloads, but any injected script can read it) ·
a non-httpOnly cookie (same XSS problem, plus CSRF) · **memory only** (chosen).

**Code.** `libs/auth/index.ts`: `let accessToken = ''` — a module variable. A reload empties it;
`_app.tsx` calls `restoreSession()`, which sends `refreshToken` (the browser attaches the cookie
because `HttpLink` has `credentials: 'include'`). The profile comes from the API's response,
never from decoding the JWT — the JWT carries only `{ sub, memberType, iatMs, jti }`.
Auth mutations use `fetchPolicy: 'no-cache'` so the token never lands in the Apollo cache.

`localStorage` still holds three harmless things: `medvia:session` = "1" (a hint, so a browser
that never logged in does not send a refresh request on every page) and the `login` / `logout`
timestamps other tabs listen to.

### 2. Refresh without races

**Problem.** The API rotates the refresh token on every use; presenting an old one after a
10-second grace is treated as theft and ends the session. React StrictMode runs effects twice,
two parallel queries can both fail with UNAUTHENTICATED, and two tabs can reload together —
each of those would send the same cookie twice.

**Code.** `refreshAccessToken()`:
- one shared promise per tab (`refreshing`) — every caller waits for the same request;
- `navigator.locks.request('medvia:refresh', …)` — the Web Locks API queues tabs of the same
  origin, so the second tab runs only after the first has stored the rotated cookie.

`apollo/client.ts` `errorLink`: on `UNAUTHENTICATED` (and only when we had a token, the operation
is not Login/Signup/RefreshToken, and it was not already retried) it returns an `Observable`
that waits for the refresh and then `forward(operation)` — the `authLink` after it reads the new
token. If the refresh fails, the caller gets the original error. `Logout` is deliberately *not*
excluded: after 15 idle minutes it must refresh and retry, or the server session would survive.

A network error during refresh keeps the session hint (try again on the next load); only the
API saying "no session" forgets it.

### 3. Cross-tab logout

The `storage` event fires in every *other* tab when one tab writes a key. `logOut()` writes
`logout`; `listenSessionEvents()` (registered in `_app.tsx`) clears the token, `userVar` and the
Apollo cache in the others. `login` makes the others call `refreshAccessToken()`. A refresh never
writes `login` — otherwise two tabs would ping-pong refreshes forever.

### 4. One source of design tokens

`scss/MaterialTheme/tokens.ts` holds every colour, radius and shadow. The MUI theme imports it;
`MuiCssBaseline` writes it onto `:root` as CSS custom properties (`--mv-primary` …);
`scss/_tokens.scss` maps SCSS names to those variables; SweetAlert's classes use the same SCSS
names. Trade-off: Sass colour functions (`rgba($primary, .5)`) cannot work on `var()`.

### 5. SweetAlert in the MedVia look

`Swal.mixin({ buttonsStyling: false, customClass: {...} })` turns off SweetAlert's own button
styles and puts our classes on every part (`scss/alert.scss`). nestar-next's function names are
kept, so pages call the same `sweetMixinErrorAlert(err.message)`. Alerts live outside React,
so they translate through the `i18n` instance from `next-i18next`.

### 6. i18n

Five locales in the URL (`/ru/…`, default `en` without a prefix), `localeDetection: false`.
Keys are the English sentences, so `keySeparator: false` / `nsSeparator: false` — a dot or colon
in "Welcome back." is text, not a nested path. Server messages are keys too: the API answers
"Wrong email or password!", the alert shows the Russian line.

### 7. Motion

CSS only (`scss/motion.scss`): staggered fade-up on load (`--mv-delay`), lift on hover, header
shadow after scroll, form fade when Log in ↔ Sign up (a React `key` remounts the fields).
`prefers-reduced-motion: reduce` turns it all off. No `framer-motion`: nothing here needs
JavaScript-driven animation, and it would add ~40 kB.

### Interview questions

1. **Why not keep the JWT in localStorage?** Any XSS can read localStorage and send the token
   away; a memory variable dies with the page, and the long-lived secret (refresh token) is in an
   httpOnly cookie script cannot read. The cost is one refresh request per page load.
2. **Your refresh token rotates. What breaks if two requests refresh at once?** The second
   presents a token that was just rotated away; after the grace window the server treats it as a
   replay and kills the session. We share one promise per tab and serialise tabs with Web Locks.
3. **How does the client retry a query after refreshing?** The Apollo error link returns a new
   `Observable`; it subscribes `forward(operation)` after the refresh resolves. The auth link
   sits after the error link, so the retried request reads the new token. A `retried` flag in
   the operation context prevents loops.
4. **How do tabs learn about a logout?** The `storage` event: writing a key in one tab fires the
   event in all other same-origin tabs. Each clears its own in-memory token and cache.
5. **The SameSite=Lax cookie is on `localhost:3000`, the app on `localhost:4000` — why is it
   sent?** SameSite compares *sites* (scheme + registrable domain), not origins; ports do not
   matter. CORS still needs `credentials: 'include'` on the client and
   `Access-Control-Allow-Credentials` + an exact origin on the server.

## F1 — Public pages (2026-10-12 / 13)

Home bands, `/clinics`, `/doctors`, `/doctors/detail`, `/clinics/detail`.

### 1. Filters live in the URL

**Problem.** A patient filters clinics (district, specialty, ₩ range, languages, interpreter,
sort, page) and expects Back, Forward, reload and a shared link to show the same list.

**Alternatives.** `useState` only (lost on reload, Back leaves the page) · a global store (same) ·
**the query string is the state** (chosen).

**Code.** `pages/clinics/index.tsx` / `pages/doctors/index.tsx` read `router.query`, turn it into
the API input (`ClinicsInquiry`), and every filter change is a `router.push` of new query keys
(`text, specialty, district, lang, min, max, interpreter, sort, page`). Unknown values are
ignored, so a hand-edited URL cannot send a bad enum to the API. The clinic page does the same
with `?doctor=`: "Show all doctors" is `router.replace(..., { shallow: true })`.

GraphQL detail found on the way: enums travel **by name** (`direction: "DESC"`), not by the
backend's numeric value.

### 2. Ids from the URL are checked before they reach the API

`isObjectId()` (`libs/utils.ts`) — a 24-hex test. `?id=nope` never becomes a request; the page
shows "Clinic not found" at once. Queries use `skip: !validId`.

### 3. Like and Follow without a refetch

`useLikeTarget` / `useFollow` update the cached object directly:
`cache.modify({ id: cache.identify({ __typename: 'Clinic', _id }), fields: { meLiked, clinicLikes } })`.
Every card and header showing that clinic re-renders from the same normalized entry. A guest gets
the login prompt and returns to the page (`?referrer=`); a like from a clinic, doctor or admin
account is refused in the client before the API would refuse it. Follow targets the **account** behind the clinic
(`Clinic.memberId`), not the clinic's `_id`.

### 4. Queries sent before the session is back

On a reload the page's queries can leave before `restoreSession()` has a token — they go out as
a guest and `meLiked` / `meFollowed` come back empty. Once the refresh succeeds,
`refetchQueries({ include: 'active' })` runs the queries on screen once more with the token.

### 5. Recommended, not top-rated

Home and list default sort is `clinicScore` / `doctorScore` — the backend batch's rank (rating
weighted by how many reviews it stands on, recent visits, followers). Sorting by raw rating would
put one 5-star review above forty 4.8 ones.

### 6. The clinic page

- **One booking card, two places.** `BookingCard` is the sticky side card on desktop and the
  content of a MUI bottom `Drawer` on mobile, opened from a fixed "Book" bar. One component, one
  state (picked treatment and doctor live in the page).
- **Derived state instead of effects.** The selected treatment is computed each render: the
  patient's pick if it still exists, else the cheapest one the `?doctor=` doctor performs, else
  the cheapest. No `useEffect` that copies props into state and runs a render behind.
- **Map without a key.** An OpenStreetMap embed iframe from `clinicLocation` (`[lng, lat]` —
  GeoJSON order). Kakao / Google Maps need an API key; `react-leaflet` would add a package.
- **Opening hours.** `openingHours()` folds the week into lines ("Mon–Sat 09:00–19:00"); weekday
  names come from `Intl.DateTimeFormat(locale, { weekday: 'short' })`, so Russian reads "пн–сб".
- **Photo grid by count.** `count-1` … `count-5` classes change the grid; the seed has two photos
  per clinic, the mockup five.
- **Honest UI.** The mockup's "replies within 15 min" and the home's "Events and promotions" have
  no data behind them: the first was cut, the second became two static cards about what MedVia
  really does (interpreters, prices), each opening a filtered clinic list.

### 7. Plurals

i18next (v23) picks the form with `Intl.PluralRules`: `t('{{count}} specialists', { count })`
reads `_one / _few / _many / _other` keys in Russian and `_one / _other` in English —
"3 специалиста", "5 специалистов". Gluing a number to a fixed word gives "3 специалистов".

### 8. Mobile layout lessons

- A flex child is at least as wide as its widest content (`min-width: auto`). The clinic page's
  doctor strip pushed the column to 700 px and the whole page scrolled sideways —
  `min-width: 0` on the column fixed it.
- `scroll-snap` snaps a card to the scroller's edge; with a 16 px gutter the first card jumped
  under it. `scroll-padding: 0 16px` moves the snap line. Both now live in the `swipe-row`
  mixin (`scss/mobile/main.scss`).
- The fixed Book bar covered the end of the footer: `#mobile-wrap:has(.book-bar) #footer`
  adds bottom padding only on pages that have the bar.

### 9. Home carousels

`swiper@11` (nestar-next's home bands use Swiper; 11 rather than nestar's 8 — maintained, cleaner
module imports). `HomeCarousel` uses MUI buttons for the arrows: they sit outside `<Swiper>`, so
their elements are handed to the Navigation module in `onBeforeInit`. `slidesPerView: 'auto'`
with a CSS slide width on a phone (one card and the edge of the next), `breakpoints` for 2 and
4 per view. No autoplay — moving content is hard to read and fails WCAG 2.2.2 without a pause.

### Interview questions

1. **Why put list filters in the URL?** The URL is state the browser already keeps: Back /
   Forward, reload and shared links work for free, and the page is a pure function of its URL.
   The cost is parsing and validating query values.
2. **How does a like show up on every card without refetching?** Apollo normalizes objects by
   `__typename` + `_id`; `cache.modify` changes that one entry and every query that references
   it re-renders.
3. **Why compute the selected treatment instead of storing it with `useEffect`?** Copying props
   into state in an effect renders twice and can drift out of sync; deriving it each render
   from the inputs is always right and simpler.
4. **What does `min-width: 0` fix in flexbox?** Flex items default to `min-width: auto` — they
   cannot shrink below their content. Long or non-wrapping content then overflows the parent;
   `min-width: 0` lets the item shrink and its own overflow rules apply.
5. **How do plural forms work across languages?** `Intl.PluralRules(locale).select(n)` returns
   a category (`one`, `few`, `many`, `other`); i18next appends it to the key. English has two
   categories, Russian four, Korean one.

## F2 — Booking (2026-10-13)

Clinic page date and time → hold → `/booking` (questionnaire, review and consent, sent) →
`/mypage/bookings`. The clinic's answer (confirm / decline) is F5.

### 1. Hold first, ask questions second

**Problem.** Filling a questionnaire takes minutes; another patient could take the same time
meanwhile, and the first patient would learn it only on "Send".

**Alternatives.** Book at once and ask questions later (the clinic gets an empty request) ·
check availability only on send (lost work) · **hold the slots for 10 minutes, then ask**
(chosen — the backend's design).

**Code.** "Request booking" calls `holdSlots`; the API reserves the treatment's consecutive
slots in one transaction (a racing patient gets `SLOT_NOT_AVAILABLE`) and returns
`holdExpiresAt`. `/booking` shows a countdown from that time (`BookingSummary`); at zero, or when
`createBooking` answers `HOLD_EXPIRED` / `SLOT_NOT_AVAILABLE` / `SLOT_TOO_SOON`, the patient is
sent back to the clinic page to pick again. The countdown runs on the server's timestamp, so
the client never decides alone that a hold is still valid.

### 2. "Any available doctor" without a backend change

`getAvailableSlots` answers for one doctor. `useAvailableSlots` asks every doctor who performs the
treatment (`Promise.all`), merges the answers by start time and remembers which doctor has each
time. The chosen time decides the doctor ("With Dr. …"), and the hold is made for that doctor.
A stale answer is ignored with a `cancelled` flag in the effect's cleanup — a fast date change
must not show the previous day's times.

### 3. Times and days are Seoul's

The API stores UTC and takes a Seoul calendar day (`date: "2026-10-14"`). The date strip comes
from `seoulDays()` and every time is printed with `seoulClock()` — both `Intl.DateTimeFormat` with
`timeZone: 'Asia/Seoul'`. A patient in Tashkent sees 12:00 for a 12:00 Seoul visit, which is the
time on the clinic's door.

### 4. Medical answers never touch the URL

The URL of `/booking` carries only what was held: ids, start, hold end, interpreter. The answers
live in React state. URLs end up in history, logs, `Referer` headers and screenshots;
`localStorage` is readable by any injected script. The cost: a reload empties the form — the
hold is still there, the patient types again.

### 5. Consents are explicit and versioned

Three checkboxes, all unticked: `SHARE_DATA` and `BOOKING_TERMS` required, `AI_SUMMARY` optional.
The client sends all three with `agreed: true|false`; the API stores each with its version
(`share-v1`, `terms-v1`) and the time, and writes the Korean AI summary only when that consent
is given — after the request, for the doctor. That is why the mockup's "AI summary preview" was
cut: there is nothing to preview before sending.

### 6. One mutation, a table of allowed moves

`updateBookingStatus` serves the patient, the clinic and the admin. The backend keeps a
transition table (PENDING → CONFIRMED / DECLINED by the clinic, → CANCELLED by the patient; a
confirmed visit cancelled by the patient only 24 h ahead; a reason required for a decline). The
client mirrors only what it must show: My Bookings offers "Cancel" when the move is allowed and
explains when it is not; the server stays the judge.

### Interview questions

1. **Two patients press "Request booking" on the same slot at once. What happens?** Both holds
   run in transactions that update the same slot documents; MongoDB commits one and gives the
   other a write conflict, the retry no longer matches "free", and that patient gets
   `SLOT_NOT_AVAILABLE` and picks another time.
2. **Why does the countdown use `holdExpiresAt` from the API instead of "10 minutes from now"?**
   The server owns the hold; the client clock can be wrong and the request took time. Showing
   the server's deadline keeps both sides in agreement.
3. **How do you merge results from several requests safely in a React effect?** Start them with
   `Promise.all`, and in the cleanup set a `cancelled` flag so an answer for old inputs is
   dropped instead of overwriting newer state.
4. **Why not keep the questionnaire in localStorage so a reload keeps it?** It is health data.
   Any XSS can read localStorage and it outlives the session on a shared computer; losing a form
   on reload is the cheaper risk.
5. **Where are booking rules enforced — client or server?** The server: the transition table,
   the 24-hour rule and the required reason. The client only hides buttons that would fail and
   shows the server's message when something still does.

## F3 — Chat and notifications (2026-10-13)

The header bell, `/notifications`, `/mypage/chat`, and one live socket under all of them.

### 1. One socket, push only

**Problem.** A clinic's reply, a translation that finishes a few seconds later, a "booking
confirmed" — the patient should see them without reloading.

**Alternatives.** Polling every few seconds (simple, but a request per tab per interval, and
always late) · GraphQL subscriptions (a second transport the API does not have) ·
**Socket.IO namespace `/live`, push only** (chosen — the API's gateway).

**Code.** `libs/hooks/useLiveSocket.ts`, mounted once in `_app.tsx` inside `ApolloProvider`:
- `io(`${REACT_APP_API_WS}/live`, { auth: { token }, transports: ['websocket'] })`. The access
  token lives in memory, not in a cookie, so it is handed over in the handshake; the server joins
  the socket to `member:<id>` (and a clinic account to `clinic:<id>`).
- The effect depends on `user._id`: login opens the socket, logout closes it; a guest has none.
- The socket only says *that* something changed. Every write still goes through GraphQL, and a
  page opened later reads the truth from GraphQL — a lost event costs freshness, never data.

### 2. Living with a 15-minute token

The server cuts the socket when the handshake token expires (`reason === 'io server
disconnect'`). Socket.IO does not reconnect after a server-side cut, and on a refused handshake
(`connect_error`) its own retries would resend the same dead token. Both handlers call
`refreshAccessToken()` — the F0 function with one shared promise per tab and a Web Lock across
tabs — then set `socket.auth = { token: newToken }` and `connect()` again.

### 3. An event bus between the socket and the pages

`liveEvents` is a plain browser `EventTarget`; each socket event is re-dispatched as a
`CustomEvent`. The socket does not know which components care; a component subscribes in an
effect and unsubscribes in its cleanup.
- Global effects live in the hook: `notification:new` bumps the unread count with
  `cache.updateQuery` (no request) and evicts `getMyNotifications` so the lists on screen read
  again; `room:updated` refetches `getMyRooms`.
- The open room (`ChatConversation`) listens to `message:new` and `message:translated` for its
  own `roomId`.

### 4. Merging messages by `_id`

The patient's own message arrives twice — in the `sendMessage` response and as `message:new`
from the server; a translation arrives later as `message:translated` with the same `_id`.
`merge()` keeps one copy per `_id` (the newer fields win) and sorts by `createdAt`. History is
paged by cursor (`before: nextCursor`), not by page number: new messages keep arriving, so
"page 2" would shift under the reader.

Socket payloads have no `displayText` (the API computes it per viewer in GraphQL), so the client
repeats the backend's `textFor`: the original if it is in the reader's language, else the
translation, else the original.

### 5. Translation needs consent

The API translates a chat only when the patient allowed AI processing (`memberAiConsentAt`);
otherwise messages are `SKIPPED`. The chat shows a banner that calls `setAiConsent(true)` and
updates `userVar`, instead of silently showing untranslated text.

### 6. Notifications in the reader's language

The API stores an English title and description plus `notificationParamsJson`. The client
renders known types from the type and params with i18n templates (`libs/notificationText.ts`)
and falls back to the server's English for a type it does not know. "Today" / "Earlier" use the
Seoul calendar day, like every date on the site.

### Interview questions

1. **Why not keep the socket inside the chat page?** Notifications arrive on every page; one
   connection in `_app` serves all of them and survives client-side navigation. A page-level
   socket would reconnect on every route change.
2. **How does the socket authenticate without cookies?** The access token goes in the
   handshake's `auth` field; the gateway verifies it in its middleware before the connection is
   accepted, then joins the socket to per-member (and per-clinic) rooms.
3. **What happens when the access token expires mid-connection?** The server disconnects the
   socket; the client sees `io server disconnect`, refreshes the token (deduplicated across
   tabs), puts the new token in `socket.auth` and reconnects.
4. **The sender receives its own message twice. How do you avoid a duplicate bubble?**
   Idempotent merge by `_id`: the second copy (or the translated copy) replaces the first instead
   of being appended.
5. **Why push only, and not write through the socket?** GraphQL already has validation, auth
   guards and errors per field; a second write path would duplicate them. With push-only, a
   missed event is fixed by the next query — the socket can be lossy without losing data.

## F4 — MyPage (2026-10-14)

**Problem.** A patient needs one place for what happens after booking: the next visit, saved
clinics and doctors, follows, reviews, their profile, and proof of who opened their medical
answers. Seven new screens, two old ones (My Bookings, Chat) moved inside.

### 1. A frame instead of a mega-page

nestar-next renders all of My Page in one route and switches components by `?category=`.
MedVia already had `/mypage/bookings` and `/mypage/chat`, so every section stays a route and
wraps itself in `MyPageFrame`:
- computer: the teal band with breadcrumbs (`Home › My Page › My Reviews`), the sticky side
  menu (`MyMenu variant="side"`), the section's page head;
- phone: no band or side menu — a "‹ My Page" link, and the overview lists every section
  (`MyMenu variant="list"`, with counters: upcoming bookings, unread chat, reviews to write);
- the guard: a guest gets the login prompt (and comes back via `referrer`), a clinic / doctor /
  admin account gets "My Page is for patient accounts"; while the session is being restored a
  skeleton keeps the page height.

Moving the guard into the frame removed the copies in My Bookings and Chat.

### 2. Reviews: the API's rules, mirrored — not invented

`isReviewable(booking)` repeats the backend's `checkCanReview`: COMPLETED, not reviewed before
(even a deleted review counts), within 30 days of `completedAt`. The "Write a review" button
(My Bookings → Past, the overview, My Reviews) only appears when the API would accept it. One
form serves both cases: `?booking=` creates (`ownVisitConfirmed` required), `?review=` edits
(prefilled; any edit goes back to moderation). The admin's "request changes" note is shown on
the card in amber; deleting asks with the red confirm and warns that the visit cannot be
reviewed again.

### 3. Lists and the API's page limit

Every list inquiry has `@Max(50)`. A "Show more" that grows `limit` would fail at 60, so
`LIST_MAX` stops it at 50 (My Bookings had this latent bug since F2). The access log is an
audit trail — every entry must stay reachable — so it pages with `Pagination`.

### 4. A cache trap: `meLiked: null`

`getFavoriteClinics` returns `meLiked: null` (everything there is liked). Requesting the field
would write `null` over the `true` that `/clinics` cached for the same `Clinic:<id>`. The
favorites fragments leave it out; an unliked card leaves the list through a local id list, then
the lists are read again for the counters.

### 5. Upload and password: the auth edges

- `useUpload`: `fetch` + `FormData` to `POST /upload/image?target=member`, the in-memory token in
  `Authorization`, one refresh-and-retry on 401 — the same rule as the Apollo error link.
- `changePassword` (in `libs/auth`): the API revokes every access token including the current
  one and returns a fresh token, keeping this device's refresh cookie. The auth module swaps the
  token, so the next request works and other devices are signed out.

### 6. "Who opened my data"

`getMyAccessLogs` lists each read of the patient's questionnaire answers or AI summary (reader,
what, booking code, Seoul time). The AI consent switch (`setAiConsent(true|false)`) sits above
it; turning it off asks first, because chat messages then stay untranslated.

### Checked

Test patient `f4.patient@medvia.test` (local DB; `npm run clean:test -- --yes` removes it): a
booking made, confirmed, moved into the past (`devShiftBookingTime`) and completed through the
API; the clinic opened the answers (one access-log row). In the browser: write review (empty
submit → three field errors; filled → "In review"), admin's "request changes" → amber note →
edit → In review → delete; unlike a clinic (card leaves, counters update); unfollow; recent
visits; AI consent on / off; photo upload (header, menu and profile update); profile save with
a phone error first; password change (wrong current → server error, mismatch → field error,
correct → still signed in). Desktop 1440 and phone 375 without horizontal scroll, RU strings,
`build:check` (95 prerendered routes).

### Interview questions

1. **Why does the frame, not each page, own the login guard?** One place decides who may see
   patient pages; a new section cannot forget it, and two prompts never stack.
2. **How do you keep a "Write review" button honest?** Mirror the server's rule on the client
   (status, already reviewed, 30-day window) for the UI, and still let the server refuse — the
   client copy is for display, the server is the authority.
3. **Why can a `null` field from one query break another page?** Apollo normalises by
   `__typename:_id`; two queries reading the same entity share fields, so the last writer wins.
   Leave out a field the API does not fill in that query.
4. **Why does changing the password return a new access token?** The API revokes all access
   tokens to sign out other devices — including this one. Without a fresh token the very next
   request would fail and need a refresh round-trip.
5. **Why paginate the access log but "Show more" the favorites?** An audit log must be fully
   reachable; a convenience list can stop at the API's page limit.

## F5 — Clinic Dashboard + Doctor Panel (2026-10-14)

**Problem.** The other side of the marketplace: a clinic must answer booking requests, keep
its doctors' time slots, chat with patients in Korean, run its catalog (treatments, doctors) and
reply to reviews; a doctor must keep their own profile and reply to reviews of their visits.
Nine clinic screens, two doctor screens, clinic sign-up.

### 1. One frame for every signed-in area

`MyPageFrame` grew into `WorkspaceFrame` (`libs/components/layout`): the band with breadcrumbs,
the side menu, the phone's back link or section tabs, a notice slot, and the guard (guest → login
and back; another account type → "This area is for … accounts"). `MyPageFrame`, `ClinicFrame` and
`DoctorFrame` only say whose area it is and what the menu holds. `ClinicFrame` also reads the
clinic once (`getMyClinic`) for the menu card and the review notice (PENDING / CHANGES_REQUESTED /
REJECTED / SUSPENDED with the admin's note).

### 2. A booking card that only offers legal moves

`ClinicBookingCard` mirrors the API's transition table:
- PENDING in time → Approve, Decline (a reason is required: the patient reads it);
- CONFIRMED before the start → Cancel (reason), Chat; after the start → Completed, No-show;
- EXPIRED / DECLINED / CANCELLED / COMPLETED → nothing to do.

The patient's answers and the Korean AI summary load only when the card opens
(`getBooking` decrypts them for this clinic — and writes an access-log row the patient sees in
"Who opened my data", F4). "Respond within 1 h 38 min" counts down to `respondDeadline`.

### 3. Schedule: one query, two layouts

`getClinicSchedule(dateFrom)` returns a week of slots (with the booking's patient and treatment).
A computer gets a grid (rows = start times used that week, columns = 7 Seoul days); a phone gets
a day strip and a list. Open and blocked slots are picked (functional `setState`, so quick clicks
don't overwrite each other) and changed in one `setSlotsBlocked` call. "Add slots" fills one
doctor's dates and hours (HH:00 / HH:30, ≤ 31 days, weekdays optional) and reports
"17 new slots of 186" — the API keeps existing ones.

### 4. The same chat, the other side

`ChatConversation` got `side: 'patient' | 'clinic'`. On the clinic side "mine" is a CLINIC
message, the language picker disappears (the API stores a clinic message as Korean whatever is
sent), and a sent message says "Patient sees it in Русский" once its translation exists.

### 5. Catalog and accounts

- Treatments: a live treatment's name / category / price / description / photos change through
  a draft that waits for MedVia; the table shows "A change is waiting for review" and offers
  "Drop change"; a never-live one is withdrawn (deleted).
- Doctors: the clinic creates the doctor's login (email + temporary password), hides / shows,
  changes the specialty, resets the password, removes. The doctor sees "You are signed in with a
  temporary password" until they set their own (`memberMustChangePassword`).
- Clinic profile: logo and photos over REST upload, hours (7 rows), languages; name, signboard,
  district and address are locked once verified (the API refuses them).
- Clinic sign-up: "I am a: Patient / Clinic" on the sign-up tab (`?as=clinic`); `signUpClinic`
  in `libs/auth` starts the session; the clinic lands on its dashboard "in review".

### Checked

Clinic `clinic03@seed` (Hanbit Dental): dashboard stats and today; two requests from the F4 test
patient — approve one, decline the other (empty reason → error); cancel with a reason; all four
tabs and search; schedule grid, block 2 slots with a note, open them again, add slots; chat
reply in Korean; treatment create (errors first) → In review → withdraw; hide / show a live one;
edit prefill; doctor create (errors first), hide / show, specialty change, password reset;
review reply; profile save (Sunday opened and closed again). Test doctor `f5.doctor@medvia.test`:
panel, temporary-password notice → own password, profile with a career row; removed afterwards.
Test clinic `f5.clinic@medvia.test`: sign-up → dashboard "in review" → admin asked for changes →
"Send for review again". Phone 375 px on every clinic page (no sideways scroll), `build:check`
162 pages. `npm run clean:test -- --yes` removes the test accounts and their clinic.

### Interview questions

1. **Why does the client repeat the server's transition rules?** To show only buttons that will
   work — the server stays the authority and still refuses anything else.
2. **How does one chat component serve two sides?** The room is the same; only "who am I" (which
   sender type is mine), the reader's language and the composer's language differ — a `side` prop.
3. **Why load the patient's answers only when the card opens?** Every read is logged as an
   access to medical data the patient can see; reading less is both cheaper and more private.
4. **Why a functional `setState` for picking slots?** Two clicks in one tick both read the same
   stale `picked`; `setPicked((current) => …)` applies them in order.
5. **What does a frame component buy you here?** One guard and one layout for three roles — a new
   area (Admin, F7) is a wrapper, not a copy.

## F6 — Community + Help center (2026-10-14)

**Problem.** Patients want to ask before they book and to read what others went through; MedVia
needs FAQ, notices and a support channel; doctors need to answer questions and write tips.

### 1. Who writes where — the API decides, the UI follows

`POSTERS` in the API: Q and A and the free board are for patients, health tips for doctors and the
MedVia team; clinics never post or comment (it would be advertising). The client mirrors it
(`libs/components/community/boards.ts`): the "Ask a question" / "Write a tip" button appears only
for the right role, the board picker on the write page offers only allowed boards, and a clinic
sees why it can't comment instead of a form that would fail.

### 2. A doctor's comment is an answer

Comments are flat and in their author's language. A doctor's comment on a question sets
`articleAnswered` (the "Doctor answered" chip) and notifies the asker (`DOCTOR_ANSWERED`); deleting
it recomputes the flag. The Doctor Panel's Q&A Answers lists questions by `answered: false / true`
and answers inline; the comment list highlights doctors with a badge.

### 3. Reports and hiding

Readers report a post or comment with a reason (spam, advertising, wrong medical information,
personal data, abuse, other). At five reports the API hides it until the admin decides (F7);
the client then shows "Post not found — it may have been hidden after reports".

### 4. Help center

FAQ by topic (MUI Accordion), notices with "Important" (pinned) first, and 1:1 inquiries: a
form (topic, optional booking, reply language) and a thread page. The admin's answer arrives as
`INQUIRY_ANSWERED` under the bell with a link to the thread. Notices come in the reader's profile
language when signed in (the API's rule), the site language for a guest.

### 5. Small reuse

`useShare` (share sheet or copy link) now serves the clinic page and posts; `ListBanner`,
`EmptyState`, `StatusChip`, `PromptDialog`-style dialogs and the `booking-tabs` segmented control
carry the look across.

### Checked

As a clinic: no write buttons, the comment box explains why. As the F4 test patient: ask a
question (errors first), comment, edit the comment, like; FAQ by topic, notices, notice page;
send an inquiry → the admin answers through the API → "Answered" in the thread and under the
bell. As `doctor01@seed`: Q&A Answers (Waiting 4 → 3), answer inline → the question shows
"Doctor answered" with the doctor badge; write a health tip → My Articles → delete. The test
answer and question were removed afterwards. Phone 375 px on every page without sideways
scroll, `build:check` 202 pages.

### Interview questions

1. **Why does the client hide the write button instead of letting the API refuse?** The API is
   the authority, but a button that always fails for clinics is a bad screen; the client mirrors
   the same table (`POSTERS`) to decide what to show.
2. **How is "Doctor answered" kept true?** The server recomputes the flag inside the comment's
   transaction on create and delete — the client never sets it.
3. **Why are posts not translated like chat?** Chat is a two-party conversation the API
   translates per room; community posts are one-to-many and the API stores only the author's
   language, so the client labels the language instead of pretending.
4. **Where do list filters live, and why?** In the URL (`?board=&answered=&text=&sort=&page=`):
   back / forward and shared links restore the same list; the inputs are validated on read.
5. **What happens at the fifth report?** The API hides the post or comment in the same request
   that records the report; readers stop seeing it until the admin restores or keeps it hidden.

## F7 — Admin panel (2026-10-15)

**Problem.** MedVia checks every clinic, treatment and review by hand before patients see it,
answers 1:1 inquiries, writes notices and FAQ, and must be able to show *who decided what*. The
API (M10) had all of it; the admin had no screen.

### 1. Its own frame and its own guard

`withLayoutAdmin` (nestar-next has the same idea) replaces the site header with a 240 px side
menu and a top bar: breadcrumb, the page's search, the bell, the admin's menu. The open section
shows its sub-pages (`ADMIN_MENU` in `AdminMenu.tsx` — one table drives the menu, the
breadcrumb and the page title). The layout is also the guard: a guest gets the login prompt,
any other account "The admin panel is for MedVia admins." — the page component is not even
rendered, so its queries never run. On a phone the menu moves into a drawer and tables scroll
inside their card.

### 2. The dashboard is one GraphQL request

`GET_ADMIN_DASHBOARD` asks five resolvers at once with **aliases**:
`getBookingStatsByAdmin`, `getBatchStatusByAdmin`, and `pendingClinics: getClinicsByAdmin(…)`,
`pendingReviews`, `pendingReports`, `pendingTreatments` with `limit: 1` — only `metaCounter.total`
is read — plus the five latest audit entries. One round trip, one loading state. The chart is
plain CSS bars (no chart library for 14 numbers); "+N vs. last Thursday" compares today with
the same weekday a week earlier from the same 14-day array. The same alias trick fills every
pill counter ("Patients (53)", "Pending (6)").

### 3. List state lives in the URL

`useUrlQuery` reads and writes `?tab=&page=&text=` with a shallow push: back / forward and shared
links restore the list; a new filter drops `page` so it never opens on page 7. The top bar's
search writes `?text=` for the pages that declare one (`SEARCH` in `LayoutAdmin`).

### 4. Decisions mirror the API's rules

- Clinics and treatments: Approve / Request changes / Reject; anything but Approve needs a
  message (the API answers `REVIEW_NOTE_REQUIRED` otherwise, the UI asks first).
- Reviews: the buttons come from a copy of the API's `MODERATION` table (`ALLOWED` — e.g. a
  hidden review can only be approved again); "Request edit" and "Hide" open one dialog with the
  broken rules (`ReviewFlag` chips) and the message to the patient.
- An edit of a live treatment is sent with `draftSubmittedAt` — if the clinic changed the draft
  after the admin opened it, the API refuses instead of approving something nobody read
  (optimistic concurrency).
- Posts and comments: `moderateContent` HIDE or SHOW; either closes every pending report of the
  target. SHOW on a visible post is "Dismiss".
- Users: block / unblock (`updateMemberByAdmin`), which also ends the member's sessions.

### 5. Gaps in the API, handled on the client

- No admin "clinic by id": the review page reads the three not-live statuses (≤ 50 each) and
  finds the clinic; live ones are reviewed on All clinics.
- The checklist on the review page is not stored (the API keeps only the decision); the
  "Korean name missing" flag is computed from `clinicNameKo`.
- The admin's medical-data card shows only the access log (`getAccessLogsByAdmin`) — never the
  answers: admins are not on the list of readers.

### 6. A namespace of its own

~290 admin strings in `common.json` pushed **every** page's data over Next's 128 kB warning
(each page carries its locale + the English fallback). They now live in `admin.json`, loaded
only by admin pages (`serverSideTranslations(locale, ['common', 'admin'])`). `useTranslation`
binds `t` to the first namespace by default; `{ nsMode: 'fallback' }` (`ADMIN_I18N`) makes it
look in `admin` and then `common` (StatusChip, specialties, "Approve" …).

### Checked

As `admin@seed` (logged in by the user): all 13 pages with seed data, desktop 1440 / a narrow
800 px pane and phone 375 px without sideways scroll; block → unblock of the F4 test patient
(counters and audit log follow); user detail with bookings and the access log; notice draft
created and removed; the inquiry thread; review dialog validation; RU texts with plurals.
`typecheck`, `lint:check`, `build:check` (public pages under 128 kB again), every admin GraphQL
document validated against the running API's schema.

### Interview questions

1. **Why one request for the dashboard?** Aliases let one GraphQL document call the same field
   several times with different arguments; the page renders once, and five cards don't race.
2. **How do you count without loading the list?** `limit: 1` and read `metaCounter.total` — the
   API returns the total with every page, so a one-row page is a cheap count.
3. **Why is the guard in the layout, not in each page?** One place to get right; pages assume an
   admin, and nothing of theirs (queries included) runs for anyone else. The API still checks
   `@Roles(ADMIN)` on every resolver — the UI guard is convenience, not security.
4. **What is `draftSubmittedAt` for?** It is a version stamp: the update matches only if the
   draft is still the one the admin saw, so a late edit by the clinic can't slip through.
5. **Why a separate i18n namespace?** Next serializes the page's translations into its HTML; a
   namespace per area keeps the public pages small and loads admin texts only for admins.

## F8 — Assistant UI (2026-10-15)

**Problem.** The backend (AI-2) has a booking assistant: a patient writes "laser toning in
Gangnam next week" in their language, the model searches clinics and free times with tools over
MedVia's own services, and may *propose* one time. The patient needed a place to talk to it and
one safe button that turns the proposal into a booking. No mockup existed; the user chose to
build straight from the chat look and the design tokens.

### 1. A floating button, a panel, no page

`AssistantLauncher` is mounted once in `_app`: a floating "Ask MedVia AI" button (it bobs and
sends out a soft ring so it is noticed; off with reduced motion) for patients and guests. A
guest gets the login prompt; clinic, doctor and admin accounts never see it (the API serves
patients only). It hides where the page owns the screen: `/booking`, chat, admin, login. The
panel is a MUI `Drawer`: 420 px on the right on a computer, full screen on a phone — the patient
can ask without leaving the clinic page.

### 2. The conversation

`AssistantPanel` keeps the turns in state; on open it restores the active session
(`getMyAssistantSession`; "no session" is a fresh start). Each reply may carry clinic cards (→
clinic page) and time options (a tap sends "I'd like …" as the next message). The API stores
only the texts of old turns, so cards come back for new replies only. Errors map to the
backend's `Messages`: a full session offers "New conversation", a failed send puts the text back
into the field. The input is always visible — locked, with a hint, until the patient agrees to
AI processing (`setAiConsent`), so nobody wonders where to write.

### 3. Confirm is the only door

The model can only *propose* (`pendingHold`, 15 minutes, a countdown on the card). The patient's
**Confirm and continue** calls `confirmAssistantHold` — the API holds the slot — and the usual
`/booking` page takes over (questionnaire, consents, request). `pendingHold` has no clinic id,
which `/booking` needs: the panel finds it among the clinic cards of the conversation by name,
else asks `getDoctor(doctorId)` for the doctor's clinic.

### 4. Model text is data, not HTML

Replies come with a little Markdown (`**bold**`, `- ` lists). `AssistantText` understands only
those and builds React elements — nothing goes through `innerHTML`, so a reply can't inject
markup.

### 5. Half the page data: no English fallback

21 assistant keys pushed the Russian and Kazakh pages to 130 kB (Next warns at 128). Each page
carried its own locale **and** the whole English file as i18next's fallback — useless here,
because the keys are the English sentences and every locale has every key. `fallbackLng: false`
removed it (every page, admin included, is under the limit again); `yarn i18n:check` fails if a
locale misses a key, so the fallback is never needed.

### 6. Reviews on the clinic and doctor pages

A patient asked where to write a review on a clinic page. A review belongs to a completed MedVia
visit (COMPLETED, within 30 days, one per booking), so there is no free-text box: `ReviewInvite`
shows "How was your visit? · Write a review" when the patient has such a visit there, otherwise
a line saying where reviews come from (with a link to My Reviews).

### Checked

As Feride (seed patient): consent gate → agree; "Laser toning in Gangnam next week" → typing
dots, a Russian reply (her profile language), 2 clinic cards, 8 time options; a time → the
proposal card with the countdown; Confirm → `/booking` questionnaire with the right clinic,
treatment, doctor and hold (left to expire); the session restored on another page; bold and
lists rendered; phone 375 px full-screen panel. Two real model calls. `typecheck`, `lint:check`,
`build:check` (no page over 128 kB), `i18n:check`, the new GraphQL documents validated against
the running API.

### Interview questions

1. **Why can't the model book by itself?** It only writes a proposal; the hold is a separate
   mutation the patient presses. A prompt injection or a hallucinated slot can at worst produce
   a wrong proposal the patient sees before anything happens.
2. **How do you show model output safely?** Treat it as text: parse the two Markdown forms you
   support into React elements, never `dangerouslySetInnerHTML`.
3. **Why one floating panel instead of a page?** The question usually starts on a clinic or
   doctor page; a drawer keeps that context and costs no navigation.
4. **What did `fallbackLng: false` trade?** A missing key would show the raw key; the check
   script turns that into a failing command instead of a silent risk, and every page halves its
   translation payload.
5. **Why does the panel restore texts but not cards?** The API stores turns as text; cards are
   tool results of one reply. Restoring them would need the API to keep tool output per turn.

## F9 — Generated site photos (2026-10-16)

**Problem.** The site mixed a design sample with no recorded source (hero), an Unsplash photo
hot-linked from its CDN (login, with a credit line) and stock photos (treatments, sign-up; one
showed a brand on a tool). The user added Hugging Face credits and asked for every image to be
generated.

- `yarn images:generate` (`scripts/generate-images.js`): FLUX.1 Krea [dev] through Hugging Face
  Inference Providers — `POST https://router.huggingface.co/fal-ai/fal-ai/flux/krea` with the HF
  token; the router bills the HF account, so one token covers every provider.
- Each file has a prompt (recorded in `docs/IMAGES.md`, state in `scripts/images-manifest.json`,
  both outside `public/` so neither is served) and a fixed seed; a file is redone only when its
  prompt changes or with `--force`. `sips` shrinks the 0.6–0.9 MB JPEGs to web size on macOS.
- Patients in the pictures come from the site's markets (Russian, Kazakh, Central Asian); the
  `IMAGES` config lost its credit fields and the join page its credit line.
- Lessons from the run: FLUX has no negative prompt — "no text, no logos" invited garbled signs,
  plain surfaces described positively removed them; fal's safety checker returns a black frame
  (`has_nsfw_concepts: [true]`) for harmless scenes (an abdominal ultrasound, an empty lobby), so
  the scripts retry with the next seed; fal bills per started megapixel, so sizes stay under 1 MP;
  one prompt template gave every male doctor the same face — per-doctor traits (hair, glasses,
  clothes, background, pose) fixed it.

### Checked

Clinics list (8 cards, all photos load), a clinic page (4 rooms in one look, 3 portraits), home
(hero + 4 treatment cards), the join page's login panel (local file, no credit), 375 px and
1440 px; `typecheck`, `lint:check`, `build:check`.

### Interview questions

1. **Why generate instead of using stock?** A stock model is a real person who would be shown as
   a fictional doctor with ratings; generated people are nobody. No licence, credit or CDN
   dependency either.
2. **How do you keep a paid generation job cheap and repeatable?** Idempotent slots keyed by the
   prompt, a seed per file, stop at the first hard error, retry only the known soft one, and sizes
   that fit the billing unit.
3. **Why can't you just write "no text" in the prompt?** Diffusion models condition on every token;
   naming text makes text likelier. Describe what should be there (bare walls, clear glass).
4. **Where does the token live?** Only in the API's `.env` (git-ignored); the frontend script reads
   it from there or the environment, so no Next env file can ever expose it.

## F9 — Health-tip photos on the page (2026-10-16)

- `ArticleCard` shows a cover (`.with-cover`) when the post has photos; the tips board renders a
  two-column `.article-grid` on desktop, other boards keep the list.
- The detail splits the text at the first blank line and puts the photos there (one full width,
  two side by side) — the mockup's rhythm without a rich-text editor.
- The write page reuses `useUpload` (target `article`) and the treatment editor's thumb pattern;
  only tips send `articleImages` (another board would be refused by the API), an edit sends the
  whole set, `[]` clears it.

### Interview questions

1. **Why does the client also skip photos for questions if the API refuses them?** The UI should
   not offer what the server will reject; the server rule is still the one that counts.
2. **Why send the whole photo set on update?** Order matters (the first is the cover); a full
   replace is simpler and idempotent compared with add/remove operations.

## F9 — CI/CD for the site (2026-10-18)

- `.github/workflows/ci-cd.yml`: `ci` = `yarn install --frozen-lockfile` → typecheck → lint →
  `i18n:check` → `next build` with placeholder `REACT_APP_*` URLs (the build only needs the right
  shape; the server builds with its own `.env.production.local`). `deploy` (push to `main`, after
  `ci`, `DEPLOY_ENABLED=true`) runs `ssh … web` with the same restricted key as the API — the
  server's `ci-deploy.sh` maps `web` to `MedVia-next/deploy.sh` — and waits until
  `https://medvia.tech` answers.
- The container rebuilds after the restart, so the site returns 502 for ~3 min; the first run
  showed it (site 502, API 200 the whole time, then the new footer live).
- Setup, secrets and the reasoning: `MedVia/docs/CI-CD.md` and the API's LEARN.md (CI/CD section).

### Interview questions

1. **Why does the frontend CI build with fake API URLs?** `next build` inlines them; CI only proves
   the code compiles and every page renders; the real values belong to the server's build.
2. **Why is the site down during a deploy and how would you fix it?** The container installs and
   builds on start. Build an image in CI, push it to a registry, and `docker compose pull && up -d`
   on the server — or run two containers and switch nginx between them.

## Motion redesign (2026-10-21)

- **Design tokens as the single source.** `tokens.ts` feeds the MUI theme and writes CSS custom
  properties on `:root`; SCSS reads them as `$vars`. Changing the palette was one file, the rest
  followed. Because the values are `var()`, Sass colour functions cannot fade them — the skins
  write `rgba()` with the token's RGB, listed in the skin's header.
- **A skin layer.** `skin.scss` is imported last and only restyles existing class names. The page
  structure and logic did not move, so the change is easy to review and to revert. The cost is
  specificity: a desktop rule (`align-items: start` for a grid) leaked into the phone's flex
  column and shrank cards — found by measuring `scrollWidth` on every page at 390px.
- **Aurora without JS.** A `::before` with three radial gradients in token colours, drifting
  with a `transform` animation; a faint grid with two linear gradients. Only `transform` and
  `opacity` animate, so the browser composites instead of repainting.
- **Hydration.** Server HTML and the first client render must match. Anything that depends on
  "now" (Seoul time, the next 7 days) renders after mount (`useMounted`), because the page is
  built statically at another time. The `/community` bug: `router.isReady` is false at build time,
  so the server and the first client render took different branches.
- **Contrast.** WCAG AA needs 4.5:1 for body text. White on `#14C8C0` is about 2:1, on `#0B7A8A`
  about 5:1 — the bright greens stay decorative.

### Interview questions

1. **How do you restyle a whole app without touching its components?** Central tokens + a skin
   stylesheet loaded last that targets the existing class names; verify every page by screenshot
   and by measuring overflow.
2. **Why animate only transform and opacity?** They run on the compositor; width, top or
   box-shadow animations trigger layout or paint every frame.
3. **What causes a hydration mismatch and how do you avoid it?** Different output on the server
   and the first client render (time, `window`, router state before `isReady`, random ids).
   Render those parts after mount or make both sides render the same placeholder.
4. **How do you respect users who dislike motion?** `@media (prefers-reduced-motion: reduce)`
   stops CSS animations; JS rotations check `matchMedia` before starting.
5. **Why not use the mockup's font?** It lacked Cyrillic; a font must cover every locale the site
   serves.


## AI-3 — Face scan page and landing band (2026-11-08)

**Problem.** A patient who does not know which treatment they need has no way in: the site
starts from a search box. The backend can read a face photo (cosmetic, never a diagnosis); the
client must take a usable photo, keep the video private, and lead from the result to clinics.

**Alternatives.**
- A plain `<input type="file">` only: simplest, but every dark, blurry or faceless photo costs a
  paid vision call and a round trip before the patient learns it was useless.
- Stream the video to the server: the server sees the face continuously — a privacy cost with no
  benefit.
- **Chosen:** the camera in the browser + MediaPipe face detection on the device; only the one
  frame the patient takes is uploaded. A gallery photo is the fallback.

**What was built.**
- `/mypage/face-scan`: AI consent → camera with live hints (no face, two faces, too far, off
  centre, too dark) → result (concern, severity, zone, summary, disclaimer, "See dermatology
  clinics") → earlier readings with delete.
- `FaceCamera`: `getUserMedia({ facingMode: 'user' })`; MediaPipe **FaceDetector** (BlazeFace,
  ~230 KB model) rather than FaceLandmarker (3.6 MB, 478 points) — a face box is all the checks
  need. Brightness from a 64 × 48 copy of the frame, five checks a second.
- Every photo — camera or gallery — is redrawn on a canvas into a ≤1280 px JPEG. Drawing keeps
  only pixels, so the gallery photo's EXIF (GPS, phone, time) is gone before upload.
- `@mediapipe/tasks-vision` is imported **dynamically** when the camera opens; the WASM (14.6 MB)
  and the model come from a CDN then. The page bundle stays 8.5 KB; the landing loads none of it.
- If the detector cannot load (CDN blocked, old browser) the camera still works without hints.
- Landing: a second way in under the hero search ("Not sure which treatment you need?") and a
  band with a drawn face being scanned — a drawing, never a real person's photo.

**Checked.** Desktop 1440 px and phone 375 px (EN, UZ): consent, gallery photo → result,
delete, guest → login prompt, no horizontal scroll, no console errors; the MediaPipe version,
WASM and model load and a detector runs. Not checked here: the live camera (blocked in the
preview browser) — try it in Chrome or Safari on `localhost`.

### Interview questions

1. **Why run face detection in the browser?** Privacy (the video never leaves the device), cost
   (a bad photo never reaches the paid model) and speed (hints in real time, no round trip).
2. **How do you remove EXIF from a photo without a library?** Draw it on a canvas and export
   the canvas: the output is built from pixels only. The server strips metadata again — the
   client is never trusted for it.
3. **Why a dynamic `import()` for MediaPipe?** 14.6 MB of WASM would slow every visitor; only a
   patient who opens the camera pays for it.
4. **Why does the camera need HTTPS?** `getUserMedia` is limited to secure contexts (HTTPS or
   `localhost`), so a page on plain HTTP cannot open a camera.
5. **How do you keep a "skin reading" from becoming a medical claim?** Fixed wording (cosmetic,
   not a diagnosis), a disclaimer on every result, routing decided by the server, and a
   SEE_DOCTOR concern that never names a disease.

## N1 — "Ask MedVia Navi" on the help center (2026-11-08)

**Problem.** Patients ask the same questions the guides and FAQ already answer ("how far ahead can
I book?", "what to bring?"), in Russian or Uzbek, while the FAQ is in English. MedVia Navi (a RAG
service) answers from MedVia's own content in the question's language and names its sources.

**What was built.** A card at the top of `/cs` → FAQ: a question field, three example questions,
the answer with every `[n]` as a small badge, the sources as chips (the cited one highlighted, a
link when the source has a page — a clinic, an article, a notice), a refusal style with a pointer
to the 1:1 inquiry, and the disclaimer. GraphQL `askNavi` through MedVia — the browser never sees
Navi's key. Guests are asked to log in (MedVia limits each member per minute).

**Decisions.** On `/cs`, not a second floating button: the assistant already owns the corner, and
the help center is where a patient looks for answers. `useLazyQuery` with `no-cache`: answers are
not reused from the Apollo cache — the content behind them changes. Sources are sorted cited first.

### Interview questions

1. **Why show the sources at all?** A patient can check the answer, and a wrong one points at the
   document to fix — trust comes from being checkable.
2. **Why does the browser call MedVia, not Navi?** The key stays on the server, and MedVia knows the
   member for the rate limit.
3. **How do you render `[1]` inside text without `dangerouslySetInnerHTML`?** Split on the pattern
   and map parts to React nodes — no HTML from the model ever reaches the DOM.
4. **What does the user see when Navi does not know?** A distinct "refused" style and a way to a
   human (the 1:1 inquiry) — a dead end is worse than "I don't know".

## N3 — Navi's answer word by word (2026-12-25)

**Problem.** The model needs seconds. The card showed "Navi is reading…" until the last word.

**Alternatives.** `useLazyQuery` (one response, all at once); `EventSource` (GET only, no
`Authorization` header); the socket (cancel and tab routing by hand). **Chosen:** `fetch` and
`response.body.getReader()` in `useNaviStream`, one JSON object per line.

**Decisions.** `done` replaces the collected pieces: the server's checked answer is the truth, the
pieces are a preview. A stream that ends without `done` shows the error, never half an answer. An
`AbortController` per question: an old answer cannot write into a new one. `aria-busy` until `done`,
so a screen reader does not read every word separately. The caret stands still with
`prefers-reduced-motion`.

### Interview questions

1. **Why `decoder.decode(value, { stream: true })`?** A chunk can end inside a two-byte Cyrillic
   letter; without it both halves become "�".
2. **What aborts the request, and what does it save?** Unmount or a new question. The API passes the
   abort to Navi, so the only model is free for the next patient.
3. **Where is the 15-minute token refreshed, without Apollo's error link?** In the hook: a 401 →
   `refreshAccessToken()` once → the same question again.
