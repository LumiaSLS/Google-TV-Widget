# AI recommendations from your Simkl ratings, for Nuvio

A website and a [Nuvio](https://nuvio.tv) add-on in one repository. It reads your ratings from [Simkl](https://simkl.com) and builds up to three rows:

1. AI Recommended TV Shows
2. AI Recommended Movies
3. AI Recommended Anime

The higher you rated something, the more the picks resemble it. Everything runs on GitHub: GitHub Actions builds the lists once a day, GitHub Pages serves them. It costs nothing: the AI is a small open-source model that runs inside the workflow, without an account or a key. The add-on uses the Stremio protocol, so it also works in Stremio.

## Set up

1. **Make the site possible.** GitHub Pages and Actions are free for public repositories; Pages on a private one needs a paid plan. To make this one public: **Settings > General > Danger Zone > Change visibility**.
2. **Turn on Pages.** **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. **Publish.** Get this code onto the `main` branch. If it was there before step 2, open **Actions > Update recommendations > Run workflow** instead.
4. **Open the site**, `https://<owner>.github.io/<repository>/`, and follow its three steps:
   - a GitHub token for this one repository, so the page can save your settings;
   - your Simkl connection. You register a free app on Simkl (AUTH V2, type "TV, devices & command line") and approve a code;
   - which rows you want, and how strongly high ratings count.
5. **Install.** Copy the address the site shows (it ends in `manifest.json`) into Nuvio's add-ons screen.

Nuvio needs an add-on that supplies title details, such as Cinemeta, next to this one.

## How the ranking works

Each rating becomes a weight. With the default setting:

| Rating | 10 | 9 | 8 | 7 | 6 | 5 | 4 to 1 |
| - | - | - | - | - | - | - | - |
| Weight | 100% | 64% | 36% | 16% | 4% | 0% | -15% to -60% |

A pick's score is the weight of the title it resembles times how similar it is. Further matches add to that, each counting half as much as the one before; matches with titles you disliked subtract. Community ratings shift the result by a few percent, and a favourite that already led several picks counts a bit less for the next one, so one title cannot fill a row.

Newer titles come first when the match is about equal. The score is multiplied by a factor for the release year:

| Released | This year | 2011 | 2010 | 2000 | 1995 and earlier |
| - | - | - | - | - | - |
| Factor | 100% | 90% | 70% | 50% | 40% |

An older title can still make a list by resembling a favourite much more closely.

Similarity comes from two sources. The language model [all-mpnet-base-v2](https://huggingface.co/sentence-transformers/all-mpnet-base-v2) reads the story and genres of every candidate and compares them with every title you rated. Simkl's lists of similar titles and viewer recommendations supply the candidates and count for 40% where they pair two titles themselves. The code is in [`src/ai.js`](src/ai.js) and [`src/recommend.js`](src/recommend.js).

The model judges what a title is about, not how it feels to watch. It does not know that a show is slow or beautifully shot; the viewer lists make up for some of that.

Up to 60 liked and 20 disliked titles per row are used, highest and most recent ratings first.

## What is left out

| In your Simkl list | Suggested? |
| - | - |
| Watched, rated or not | No. Untick **Leave out titles I have already watched** to allow them. |
| Plan to Watch | No. Untick **Leave out titles already on my Plan to Watch list** to allow them. |
| Watching, on hold, dropped, or rated 5 or lower | Never |

## When lists change

The workflow runs every day. Titles you have watched since disappear then, unless you allowed watched titles. New picks are made when your ratings changed and the interval you chose (a day by default) has passed.

## What is public

The site and the lists are public, including lines such as "Because you rated Dark 10/10". The Simkl token is a GitHub Actions secret. Your library is kept between runs in the Actions cache, encrypted with a key derived from the Simkl token. The AI model runs in the workflow, so your ratings are not sent to any AI service.

## Development

```bash
npm ci
npm test
npm run build
```

`npm run build` writes the site to `dist/`. Without configuration it builds the setup page and empty rows.

Movie, TV and anime data from [Simkl](https://simkl.com). Not affiliated with Simkl or Nuvio.
