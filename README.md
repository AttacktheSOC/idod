# In Defense of Defenders (IDOD)

The site at [indefenseofdefenders.org](https://indefenseofdefenders.org).

The aim is simple: point human rights defenders, civil society organizations and nonprofits toward help that already exists, and do what little I can with my particular niche set of skills to help them protect themselves.

This is something I've wanted to do for a long time at some level but never knew where to start, how much impact I could actually make (if any), and in what form to act. So here is an attempt at starting something, anything. Just getting it out there and seeing where it leads.

## Working on it

Needs Node 20 or newer.

```
npm ci
npm run serve    # local preview
npm run build    # builds to _site
npm test         # checks the build: dashes, internal links, headings
npm run links    # opens every outside link and reports dead or moved ones
```

| To change | Edit |
| --- | --- |
| The directory | `src/_data/directory.json` |
| "What's going on?" on the homepage | `src/_data/situations.json` |
| The dilemmas | `src/_data/dilemmas.json` |
| Email, Signal username, menu | `src/_data/site.json` |
| Page text | `src/*.njk` |

When you check an entry, open the page and read it, then update its `checked` date. The link checker runs monthly and can't tell when a fund has closed.

## The dilemmas

Each one is a made-up person with a real kind of problem, two or three sensible options, and a pointer to who helps. Visitors get a random one they haven't opened yet. There's no schedule: add an entry to `dilemmas.json` and it's in the mix.

`sources`, `defenderReviewed` and `lastVerified` are for editors and never show on the site. Only set `defenderReviewed` to true after someone who has done this work has read it.
