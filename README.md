# Doomsday Blocker

A Chrome extension that hides anything about *Avengers: Doomsday* on YouTube and
Instagram until you have seen the film. By default it hides anything Marvel at
all, because a spoiler rarely announces itself.

It runs entirely on your computer. Nothing you browse is sent anywhere.

<img src="docs/feed.png" width="760" alt="A video feed with three videos visible, two replaced by grey panels reading 'Hidden: possible spoiler' and one reading 'Could not check this one'">

*A made-up feed with the real extension running. Two items were hidden for
their words (one of them spelled `#d00msd4y`), and one could not be checked
because its picture would not download.*

**Contents:** [Install](#install) · [What you will see](#what-you-will-see) ·
[How it works](#how-it-works) · [How well it works](#how-well-it-works) ·
[Privacy](#privacy-and-permissions) · [Limits](#limits) ·
[Development](#development)

## Install

1. `npm install`
2. `npm run setup` (once; downloads the image model, about 335 MB, into this folder)
3. In Chrome open `chrome://extensions`, switch on **Developer mode**, click
   **Load unpacked** and pick this folder.
4. Refresh any YouTube or Instagram tabs that were already open.

Step 2 can be skipped: the extension then checks words only, and the popup says so.

After changing any file, press the reload arrow on the extension's card in
`chrome://extensions`, then refresh the tabs.

### A safe first test

Open the popup, add `sourdough` under "Your own words to hide", and search
YouTube for sourdough. Every result should turn into a grey panel. Remove the
word again afterwards.

## What you will see

**A grey panel in place of the whole item.** It never shows the title, the
picture, or the word that matched. A single click does nothing, so you cannot
open something by accident.

**Press and hold for 1.5 seconds to show it anyway.** A bar fills along the
bottom edge while you hold:

<img src="docs/hold.png" width="300" alt="A grey panel with a progress bar half way along its bottom edge">

**Hidden videos are paused and muted**, including the one in the player. Its
title is hidden too:

<img src="docs/player.png" width="520" alt="A video player and the title under it, both replaced by grey panels">

**Comments are judged one at a time**, so one spoiler does not cost you the
whole thread:

<img src="docs/comments.png" width="560" alt="Three comments; the middle one is replaced by a strip reading 'Hidden comment, hold to show'">

**"Could not check this one"** means the picture could not be downloaded or
the image model is not working. The item stays hidden and is retried twice.

The number on the toolbar icon is how many items were hidden on that tab.

### The popup

<img src="docs/popup.png" width="300" alt="The popup in light mode"> <img src="docs/popup-dark.png" width="300" alt="The popup in dark mode">

Each bar at the top stands for one item hidden today.

| Setting | What it does |
| --- | --- |
| Switch at the top | Turns the whole thing on or off. |
| Anything Marvel | Hides the whole franchise. Safest, and it over-hides. This is the default. |
| This film only | Hides only what is clearly about this film. Fewer false alarms, more risk. |
| Check pictures | Looks at thumbnails and video stills, not only words. The slider trades missed items against false alarms. |
| Keep checking while a video plays | Watches the playing video and covers it if franchise footage appears. |
| Hide all YouTube comments | Removes the comment section altogether. |
| Your own words to hide | Anything you add hides an item on its own, in both modes. |
| Pause for 10 minutes | Shows everything, then switches itself back on. |

## How it works

### The four rules it is built on

1. **Hidden until proven harmless.** Every picture and video on the page
   starts invisible and is shown only after it passes the checks. If the
   extension breaks, or a site changes its layout, things stay hidden rather
   than leak.
2. **Over-hide on purpose.** Nobody can list every spoiler in advance, so the
   default is the whole franchise, and every threshold is set to catch more at
   the cost of some false alarms.
3. **A cover never tells you why.** The panel shows no title and no matched
   word. Internally a verdict carries only a category letter.
4. **Everything stays on your machine.** The term list, the image model and
   the scoring all live in this folder.

### The parts

```mermaid
flowchart LR
  subgraph tab ["A YouTube or Instagram tab"]
    css["prepaint.css<br>hides all pictures first"]
    engine["engine.js + site rules<br>finds items, reads their words"]
    watch["frame-watch.js<br>samples the playing video"]
  end
  worker["service worker<br>settings, score cache, counters"]
  model["offscreen page<br>the image model"]
  popup["popup"]
  engine <--> worker
  watch --> engine
  worker <--> model
  popup <--> worker
```

| Part | File | Job |
| --- | --- | --- |
| Style sheet | `src/content/prepaint.css` | Loaded before the page has any content. Makes every image, video and background picture invisible, and draws the grey panels. |
| Engine | `src/content/engine.js` | Watches the page for new items, asks the site rules what each one is, runs the word check, asks for picture scores, and marks each item shown or covered. |
| Site rules | `src/content/sites/*.js` | One file per site: which elements are items, where their words are, which picture belongs to them. A generic file handles anything unrecognised. |
| Cover | `src/content/cover.js` | Swallows clicks on covered items, runs press-and-hold, keeps covered videos paused and silent. |
| Frame watch | `src/content/frame-watch.js` | Grabs frames from the playing video and has them scored. |
| Word matching | `src/core/normalize.js`, `text-classifier.js`, `terms.data.js` | Cleans up text and compares it with the term list. |
| Service worker | `src/background/service-worker.js` | Passes picture requests to the model, remembers scores, counts what was hidden. |
| Model page | `src/offscreen/vision.js` | A hidden page that loads the image model once and scores pictures. |
| Popup | `src/popup/*` | The settings. |

### What happens to one item

```mermaid
flowchart TD
  a["An item appears on the page"] --> b["Its pictures are invisible (style sheet)"]
  b --> c{"Do its words match the list?"}
  c -- yes --> hide["Grey panel"]
  c -- no --> d{"Is it near the screen?"}
  d -- "not yet" --> wait["Stays invisible"]
  d -- yes --> e["Thumbnail and stills are scored"]
  e -- "looks like the franchise" --> hide
  e -- "could not be checked" --> unk["'Could not check' panel, retried twice"]
  e -- "looks harmless" --> show["Shown"]
  show --> f{"Is it a playing video?"}
  f -- "two frames in a row look like the franchise" --> hide
```

In order:

1. The style sheet is injected at `document_start`, before the page's own
   code runs. From the first frame, no picture is visible.
2. A `MutationObserver` reports every element the site adds. The engine
   handles those reports synchronously, which means before the browser paints
   them. The word check is fast enough for that (a whole page costs 50 to
   80 ms in total), so an item with a matching title is covered before it is
   ever drawn.
3. An item that arrives with its picture but no words yet is held back for up
   to 0.7 seconds rather than judged on nothing.
4. An item that passes the word check has its picture checked once it comes
   within about a screen's height of the viewport. Until the score is back,
   the picture stays invisible; the words are already showing.
5. A video that passed both checks is watched while it plays.

### Check 1: words

**What is read.** Everything written on the item: title, channel or username,
caption, hashtags, description snippet, link text, hover labels, and the
automatic image descriptions Instagram attaches to photos (which often contain
text found inside the picture).

**Clean-up first.** People disguise words to dodge filters, so text is
normalised before matching. With `sourdough` standing in for a term on the
list, all of these are caught:

| Written as | Undone by |
| --- | --- |
| `S O U R D O U G H`, `s.o.u.r.d.o.u.g.h` | Joining runs of single characters |
| `s0urd0ugh`, `5ourd0ugh` | Reading digits and symbols as the letters they imitate |
| `𝓼𝓸𝓾𝓻𝓭𝓸𝓾𝓰𝓱`, `ＳＯＵＲＤＯＵＧＨ`, `🅢🅞🅤🅡🅓🅞🅤🅖🅗` | Folding fancy Unicode alphabets back to plain letters |
| `soürdough`, or a Cyrillic `о` in place of `o` | Stripping accents and swapping look-alike letters from other alphabets |
| `sourdoooough` | Collapsing stretched letters |
| `sour​dough` with an invisible character inside | Removing zero-width characters |
| `sour dough`, `sour-dough` | Matching across spaces and punctuation |
| `#sourdoughlovers`, `@thesourdoughguy` | Looking inside long hashtags and usernames |
| `sourdoughs` | Allowing a plural or possessive `s` |

A term split across words must still start where a word starts and end where a
word ends. That is why `sour dough` matches but `sour doughnuts` does not:
without that rule, ordinary neighbouring words spell terms by accident.

**The list has tiers.** Not every term means the same thing, so each sits in
one of six groups:

| Tier | What is in it | Terms | "Anything Marvel" | "This film only" |
| --- | --- | --- | --- | --- |
| A | The film's title in its many spellings and languages, plus your own words | 149 | Hides | Hides |
| B | Franchise-wide words | 268 | Hides | Needs a second signal |
| C | Names: characters, cast, creators | 1,297 | Hides | Needs a second signal |
| Cx | Names that are also everyday words | 166 | Needs a second signal | Only counts as a second signal |
| D | Context words such as "spoiler", "ending", "leak" | 157 | Only counts as a second signal | Only counts as a second signal |
| S | Everyday words that merely contain a term | 146 | Never matched | Never matched |

A "second signal" is any other term found in the same item. Two spellings of
the same thing count once, and where a short term sits inside a longer one
(a surname inside a full name) only one of them counts.

**Loose text.** Words that are not part of any recognised item, such as
search suggestions and topic chips, are judged in small pieces and blanked
individually. A matching browser-tab title is replaced with the site's name.

The list was written from general knowledge of the franchise before the film
came out. It is stored encoded in `src/core/terms.data.js` so that nobody
reads it by accident (see [Keeping it spoiler-free](#keeping-it-spoiler-free-for-you)).

### Check 2: pictures

Words miss a lot: a clip with a vague caption, a thumbnail that is itself the
spoiler. So pictures are checked as well.

**The model.** [CLIP](https://openai.com/research/clip) (the ViT-B/32
version), run in the browser by transformers.js and ONNX Runtime. CLIP places
pictures and sentences in the same space, so a picture can be compared with
descriptions. It lives in an offscreen page, a hidden extension page that
stays loaded for the whole browser session. It runs on the graphics chip
through WebGPU and falls back to the processor if that is unavailable.

**The score.** `npm run setup` turns two sets of short descriptions into
vectors: 35 that describe things to hide and 56 that describe everyday
content. Only those vectors ship; the half of CLIP that reads text is not
needed while you browse. For each picture the model produces one vector, which
is compared with all 91. The score is the share of the match that lands on the
"hide" descriptions, a number from 0 to 1.

**Which pictures.**

- YouTube: the thumbnail, plus three stills YouTube generates from inside
  every video. A harmless thumbnail does not help a video whose footage
  gives it away. The highest of the four scores counts.
- Instagram: the post image or the cover of a video. Where a video has no
  cover, a frame is captured from the video itself.
- Anything smaller than 100 pixels both ways is treated as an icon or avatar
  and not checked.

Pictures are squeezed to the model's square rather than cropped, so the edges
of a wide thumbnail and the top and bottom of a vertical video are seen too.

**The threshold.** A picture is hidden when its score reaches 0.75. That
number comes from `npm run calibrate`, described under
[How well it works](#how-well-it-works). The slider in the popup moves it:

| Slider | Threshold | Franchise videos caught by picture alone | Everyday videos hidden by mistake |
| --- | --- | --- | --- |
| hides less | 0.98 | 75% | 0.2% |
| | 0.93 | 89% | 1.1% |
| middle (default) | 0.75 | 95% | 5.9% |
| | 0.40 | 97% | 23% |
| hides more | 0.13 | 99% | 56% |

**Proving the model works.** Graphics drivers sometimes compute garbage
silently, which here would mean every picture scoring "harmless". So setup
also makes a small test picture and records what the model says about it. At
start-up the browser must reproduce that answer. If the graphics chip fails
the test, the processor is tried; if that fails too, nothing is trusted and
pictures stay hidden.

**When a picture cannot be checked.** It stays hidden under "Could not check
this one" and is tried again after 4 and 15 seconds. One exception: in "This
film only" mode, a single picture that will not download is shown on the
strength of its words. A model that is not working at all hides pictures in
both modes.

**Speed.** A card's thumbnail and stills go through the model together: about
50 ms per card on the graphics chip, about 1 second on the processor alone.
Scores are remembered for the browser session, so a video is only ever scored
once.

### Check 3: the playing video

Two things get past the first two checks: adverts that play before a video,
and unrelated videos that cut to film footage. So about twice a second a frame
of the playing video is grabbed, shrunk and scored.

Checking a video hundreds of times gives hundreds of chances for a false
alarm, so frames must clear a much higher bar than thumbnails (0.99 instead of
0.75 at the default setting), twice: a frame over the bar triggers a second
look 0.15 seconds later, and only if that one agrees is the video covered,
paused and muted.

This check reacts after the fact. In tests the cover appeared 0.1 to 0.8
seconds after the cut. A covered advert is muted but left running, and the
cover lifts by itself when the advert ends.

### Covering and revealing

A cover is nothing but two attributes on the item's own element. The style
sheet does the rest: it paints the panel and its label as backgrounds and
makes everything inside invisible. No elements are added to the page, so the
sites' own code is not disturbed and has nothing to trip over.

While an item is covered:

- Clicks, key presses and hover events on it are stopped before the site sees
  them. It cannot be opened, and hovering does not start a preview.
- Any video inside is muted and paused, and kept that way if the site tries to
  restart it.
- Pressing and holding for 1.5 seconds reveals it. That video stays revealed
  until the page is reloaded, and its sound and playback are put back the way
  they were.

### Site rules

**YouTube.** The rules know about 50 kinds of element: results, sidebar
suggestions, Shorts, playlists, posts, notifications, adverts, the player, the
end-of-video suggestions, comments and live chat.

- *Recycled elements.* YouTube reuses the same element for different videos as
  you scroll. A verdict therefore belongs to a video id, not to an element:
  when an element's id changes, its picture is hidden again and re-judged in
  the same step.
- *Moving between videos.* YouTube changes the address and starts the next
  video before it updates the title on the page, so for a moment the page
  shows the old title over the new video. The player is kept hidden during
  that gap, and the new title is fetched directly by video id.
- *Shorts.* Upcoming Shorts sit in the page with a thumbnail and no words.
  Their titles are looked up by id, so each is judged before you scroll to it.

**Instagram.** Posts and the links in grids are recognised; the words are the
caption, the username and the image description. Profile pictures are left
alone. Reels and Stories have no stable element names, so they go through the
generic rules.

**Anything unrecognised.** For any sizable picture or video the rules do not
know, the engine walks up the page from it until it finds the smallest block
that holds that picture and its text but no other large picture, and treats
that block as the item. This is what keeps protection on when a site renames
its elements.

## How well it works

All of this was measured by scripts that print counts only.

**Picture check** (`npm run calibrate`): 1,811 real videos were collected from
YouTube searches and sorted by their titles into 697 franchise videos, 886
everyday ones and 228 near misses (trailers for other blockbusters). Their
7,233 thumbnails and stills were scored.

| | Result |
| --- | --- |
| Franchise videos caught by picture alone | 95% |
| Everyday videos hidden by mistake | 5.9% |
| Trailers for other blockbusters hidden | 79% |

**Real YouTube** (`node test/live-youtube.mjs`):

| | Result |
| --- | --- |
| Franchise searches | Nothing containing a franchise word was left showing |
| Unrelated searches | 18 of 546 items hidden by mistake (3.3%): 14 by picture, 4 by words |

**Playing video** (`node test/live-watch.mjs`): across 14 unrelated videos and
about 10 minutes of footage, none was covered by mistake. With a lower bar the
same videos were interrupted about once every 9 minutes, which is why the bar
is where it is.

**Automated tests**: 21 unit tests of the word matching and 52 checks in a
real browser, including one that records every frame and fails if a hidden
picture was ever on screen.

## Privacy and permissions

| Permission | Why |
| --- | --- |
| `storage` | Your settings and today's counts. |
| `offscreen` | The hidden page that holds the image model. |
| youtube.com, youtube-nocookie.com, instagram.com | To run on those pages (the second is YouTube's embedded player). |
| ytimg.com, ggpht.com, googleusercontent.com, cdninstagram.com, fbcdn.net | The servers the two sites load pictures from. The model has to download a picture itself to look at it. |

The extension makes two kinds of request of its own, both without cookies:

- It downloads again the pictures it is checking, from the same servers the
  page got them from.
- It asks YouTube for the title of the video in the player, and of upcoming
  Shorts, by video id.

There is no analytics and no server. Settings and counts are kept in the
browser's extension storage; picture scores are kept until the browser closes.

## Limits

- Nothing is 100%. Text with no recognisable words, or something said aloud in
  an unrelated video, gets through.
- The check on playing video reacts after a frame has been shown.
- Chrome on a computer only. Phone apps are not covered.
- Instagram was only tested on public pages without logging in. The home feed,
  Stories and Explore rely on the same rules but have not been seen working.
- The term list was written from what was known before the film's release.
- Strict mode hides most trailers for other blockbusters, and about 1 everyday
  video in 17.
- Some videos cannot be read frame by frame (the browser protects media served
  from another site). Those are judged on their words and cover picture only.
- Both sites change their layouts. Unrecognised items are still checked by the
  generic rules, but covers may look rougher until the site rules are updated.

## Keeping it spoiler-free for you

- Do not open or decode `src/core/terms.data.js`. It holds the term list.
- Add terms without seeing the list: `npm run terms:add "some phrase"`.
- Do not browse `.cache/calib/`. It holds thumbnails downloaded for calibration.
- Every test and script prints counts only, never titles or pictures.
- The pictures in this README come from a made-up page (`docs/demo/`), not
  from either site.

## Development

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests for the word matching (made-up terms only). |
| `npm run e2e` | Starts Chromium with the extension and checks fake YouTube and Instagram pages served under the real addresses. |
| `npm run setup` | Installs the model runtime, the model and the description vectors. |
| `npm run calibrate` | Collects video ids, scores their pictures, prints catch and false-alarm rates. Add `--write` to save the threshold, then run setup again. |
| `node test/live-youtube.mjs` | Runs the extension against the real YouTube, headless. |
| `node test/live-watch.mjs` | Plays unrelated real videos and counts mistaken covers. |
| `node scripts/screenshots.mjs` | Redraws the pictures in this README. |
| `npm run terms:stats` | Size of the term list, by tier. |

There is no build step: Chrome loads the files in `src/` directly.

```
manifest.json
src/
  content/      runs in the page: style sheet, engine, cover, frame watch, site rules
  core/         shared logic: text clean-up, word matching, term list, scoring maths
  background/   service worker
  offscreen/    the page that holds the image model
  popup/        settings
scripts/        setup, calibration, term list tool, README screenshots
test/           unit tests, browser tests and their fake pages, live-site runs
docs/           README pictures and the made-up pages they are taken from
icons/
vendor/, models/, .cache/   created by setup and calibration; not in git
```
