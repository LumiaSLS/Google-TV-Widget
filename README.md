# AI recommendations from your Simkl ratings, for Nuvio

A website and a [Nuvio](https://nuvio.tv) add-on in one repository. It reads your ratings from [Simkl](https://simkl.com) and builds up to three rows:

1. AI Recommended TV Shows
2. AI Recommended Movies
3. AI Recommended Anime

The higher you rated something, the more the picks resemble it. Everything runs on GitHub: GitHub Actions builds the lists once a day, GitHub Pages serves them. The add-on uses the Stremio protocol, so it also works in Stremio.

## Set up

1. **Make the site possible.** GitHub Pages is free for public repositories; a private one needs a paid GitHub plan. To make this one public: **Settings > General > Danger Zone > Change visibility**.
2. **Turn on Pages.** **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. **Publish.** Get this code onto the `main` branch. If it was there before step 2, open **Actions > Update recommendations > Run workflow** instead.
4. **Open the site**, `https://<owner>.github.io/<repository>/`, and follow its four steps:
   - a GitHub token for this one repository, so the page can save your settings;
   - your Simkl connection. You register a free app on Simkl (AUTH V2, type "TV, devices & command line") and approve a code;
   - optionally a [Claude API key](https://platform.claude.com/settings/keys). Without one the rows still work, ranked from Simkl's own "similar titles" lists;
   - which rows you want, and how strongly high ratings count.
5. **Install.** Copy the address the site shows (it ends in `manifest.json`) into Nuvio's add-ons screen.

Nuvio needs an add-on that supplies title details, such as Cinemeta, next to this one.

## How the ranking works

Each rating becomes a weight. With the default setting:

| Rating | 10 | 9 | 8 | 7 | 6 | 5 | 4 to 1 |
| - | - | - | - | - | - | - | - |
| Weight | 100% | 64% | 36% | 16% | 4% | 0% | -15% to -60% |

A pick's score is the weight of the title it resembles times how similar it is. Further matches add to that, each counting half as much as the one before; matches with titles you disliked subtract. Community ratings shift the result by a few percent, and a favourite that already led several picks counts a bit less for the next one, so one title cannot fill a row.

Claude, if you add a key, only judges similarity and proposes extra titles. The arithmetic with your ratings always happens in [`src/recommend.js`](src/recommend.js).

Up to 60 liked and 20 disliked titles per row are used, highest and most recent ratings first. Anything in your Simkl library is left out.

## When lists change

The workflow runs every day. Titles you have watched since disappear then. New picks are made when your ratings changed and the interval you chose (weekly by default) has passed, so Claude is not paid to answer the same question twice.

## What is public

The site and the lists are public, including lines such as "Because you rated Dark 10/10". The Simkl token and the Claude key are GitHub Actions secrets. Your library is kept between runs in the Actions cache, encrypted with a key derived from the Simkl token. If you use Claude, the titles you rated and watched are sent to the Claude API.

## Development

```bash
npm ci
npm test
npm run build
```

`npm run build` writes the site to `dist/`. Without configuration it builds the setup page and empty rows.

Movie, TV and anime data from [Simkl](https://simkl.com). Not affiliated with Simkl or Nuvio.
