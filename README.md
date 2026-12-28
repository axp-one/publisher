# AXP publisher

A website sells a piece of data to AI assistants, and a sponsor pays for it. This is the program that runs at the website: it shows the offer, checks the payment and hands out the data.

**Test money only.** It works on Solana's test network (devnet) with test USDC, which has no value. The real network isn't in the code.

**It needs AXP.** AXP finds the sponsor and brings the payment. That service isn't in this repository, and there is no public sign-up yet. You can read the program here, and try it on your own computer against a small pretend AXP.

## One sponsored open

```mermaid
sequenceDiagram
    actor P as Person
    participant A as Assistant
    participant W as This program, on your site
    participant X as AXP
    participant S as Payment service and Solana
    A->>W: reads your free page
    W-->>A: the page, with the offer of a sponsor
    A->>P: "Acme would pay for the full data. Do you agree?"
    P->>A: yes
    A->>W: opens the link in the offer
    W->>X: who opened it, and your price, both signed by your site
    X-->>W: a payment to your wallet, signed for the sponsor
    W->>S: is it right? Then send it
    S-->>W: it is paid
    W-->>A: the data, and one line that names the sponsor
```

The payment follows [x402](https://www.x402.org), version 2, and comes out of a [Squads](https://squads.xyz) vault. If the payment isn't confirmed in time, the assistant hears "being confirmed" and gets an address to come back to. If AXP can't pay in this quick way, it gets the price itself, pays, fetches the data and passes it on.

## Try it here

You need Node 24.2 or a later 24, or Node 26 or newer, and pnpm 11.29.1. Installing fetches the packages from the internet. After that the try-out runs on your computer alone. With another pnpm version, pnpm asks its registry first, and without the internet that takes about a minute.

```bash
pnpm install --frozen-lockfile
pnpm try
```

It shows the free page, what an assistant gets, the same link once more, and the same link in a browser. `pnpm try --stay` leaves the page open for a look. This is the real program in Cloudflare's own local runtime. AXP, the payment service and the two Solana nodes are pretend ones, from [tests/pretend.ts](tests/pretend.ts).

`pnpm check` runs the types, the build and all tests. `pnpm attacks` runs only the attacks on the program, and `pnpm faults` takes its protections out one by one and looks whether a test notices. **What it was tested against, and the main faults that were found, is in [TESTING.md](TESTING.md).**

## How it gets to a site

There are two ways. The code names both.

- **The Install button** in AXP's dashboard. AXP makes a new, temporary Cloudflare account, puts this program into it as two Workers (your site, and the data page), and hands you a link. You confirm at Cloudflare, and the account is yours. This makes a site of its own, not one in front of your existing pages.
- **The `axp` command**, also called "the publisher's command" in the code. It puts the program into your own Cloudflare account, on its own address or in front of pages that you already have. It isn't in this repository.

**When AXP's key ends.** With the button, AXP holds a key to the temporary account for about an hour, until you take the account over. In that time it could change anything in it, this program too. Cloudflare ends the key at the takeover, and the data page lets nobody in before it has seen that the key is refused, however much time has gone by. A copy of the dead key stays in the settings of the data page's Worker (`INSTALL_KEY`). One use is left for it: the data page tells AXP which wallet signature let in the first device, and knows AXP by a word made from that key. With the command, AXP never has a key to your account.

**Updates.** Nothing updates itself, and after the takeover AXP can't update the program either. With the command you install a newer version yourself. After the button there is no easy way yet. That is a gap: a fault that is found later stays in your site until you act. After an update from a version before 0.3.3, the site sells nothing until AXP has sent its settings again, at most half a day. In that time it also takes an older list of AXP's keys and older messages, as long as they haven't come to their end; AXP's current list puts an end to that.

## What AXP can't do to you

|                                                                                                                                                                                                                                                                                  | Where it is decided                                   | The test                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Change the wallet that is paid, or go below your lowest price. Both are settings in your own Cloudflare account. A change counts for offers from before too, within a minute: an open that already has its price may still be paid at that price, to the wallet that stood there | [shelf.ts](packages/paywall/src/shelf.ts)             | "AXP can change neither the wallet nor the lowest price" in [payment](tests/attacks/payment.test.ts) |
| Get data by saying "it is paid", if you have set a Solana node of your own                                                                                                                                                                                                       | [open.ts](packages/paywall/src/open.ts), `#decide`    | "somebody holds all of AXP's keys…" in [payment](tests/attacks/payment.test.ts)                      |
| Choose which data is sold. That is your own list                                                                                                                                                                                                                                 | [index.ts](packages/paywall/src/index.ts), `#forSale` | "a price is for what the publisher put on the page itself…" in [page](tests/page.test.ts)            |
| Run scripts on your pages, or offer a file for download under your name                                                                                                                                                                                                          | [page.ts](packages/paywall/src/page.ts)               | "an answer of AXP is a page or a text…" in [page](tests/page.test.ts)                                |
| Hold up your pages by being silent. A page view never asks AXP anything                                                                                                                                                                                                          | [page.ts](packages/paywall/src/page.ts), `offerFor`   | "a store that never answers holds up no page" in [page](tests/page.test.ts)                          |

## What AXP can do

- Choose the sponsor, and the sponsor's words in the offer. They arrive as plain text, never as code.
- **Choose the pages, if the program stands in front of an existing website.** An offer names the page that it stands on, and this program has no list of yours to compare with. It sees only the pages that you route through it at Cloudflare, so route no others. A page with an offer goes out as `private, no-store`: no cache keeps it any more, and each view reaches your server.
- Set a price above your lowest one, and take an offer away.
- **See the data of an open that was paid for.** It fetches that data to pass it on, or to compare it with its fingerprint. Data that nobody paid for stays with you.
- See who opens a link. The table below says what is sent.
- Write the page that an opened link shows, when it doesn't come from this program itself. It runs without scripts and without your cookies.
- Stop your sales by being silent. AXP sends its settings twice a day, and nothing is sold any more three days after the last ones, usually after two.
- Without a Solana node of your own: be believed 10 times a day that a payment landed. Set `SOLANA_NODE`, and it is never believed. See [SECURITY.md](SECURITY.md).

## What your site tells AXP

| When                                                             | What                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Somebody opens a link under `/.axp/o/`, also one that is made up | Their network address, the name that their browser or assistant gives itself, the link, and when it arrived. For a visitor that calls itself ChatGPT also a signed price for this one open |
| AXP asks for a price, pays or collects the data                  | The price, the publisher's receipt, the data, how long each step took, and when an assistant was given the data                                                                            |
| What you sell has changed                                        | A list of what is on sale: the page's number at AXP and the fingerprint of its data, with your wallet and your lowest price                                                                |
| The data page looks for your pages, or its first device came in  | Your site's number. After the first device came in also the wallet's signature that let it in, with the text that was signed. It moves no money and lets nobody else in                    |
| Anybody asks at `/.axp/key`, without a key                       | Your site's number and public key, your wallet, **your lowest price**, and the version                                                                                                     |
| Somebody views a page                                            | Nothing                                                                                                                                                                                    |

**Your lowest price is public.** AXP reads it before it knows any key of your site, so it can't be kept for AXP alone. Don't set it as a secret limit for bargaining.

**The payment service** in `FACILITATOR_URL` gets the payment and the address of the open, but nothing about the visitor. **Your Solana nodes** are asked about the payment.

**What AXP keeps,** which you can't check from this repository: for 30 days, the first part of the visitor's network address with each opened link. When ChatGPT's visit led to an open, also the report that your site signed, with the full address. That is an address of OpenAI's servers and not of a person: AXP takes a visitor for ChatGPT only if the address is on [OpenAI's public list](https://openai.com/chatgpt-user.json). For those reports no end is set yet.

## What is in here

|                                                           |                                                      |
| --------------------------------------------------------- | ---------------------------------------------------- |
| `packages/paywall/src/index.ts`                           | The front door. Start here                           |
| `packages/paywall/src/open.ts`                            | One paid open: one payment, once                     |
| `packages/paywall/src/shelf.ts`                           | Prices, and what is believed of AXP                  |
| `packages/paywall/src/page.ts`                            | Puts the offer on a page, and answers an opened link |
| `packages/paywall/src/data.ts`, `door.ts`                 | Signing in to the data page with a passkey           |
| `packages/paywall/src/desk.ts`, `workbench.ts`, `screen/` | The data page, where you write pages and put in data |
| `packages/core/src/messages.ts`                           | Every message between your site and AXP              |
| `packages/solana/src/payment.ts`                          | Reads a payment and refuses every other shape        |
| `tests/`, `tests/attacks/`                                | The tests, the attacks, and the pretend AXP          |

## What isn't proven here

- **No real payment.** Here the payment service and Solana are pretend. We test against real ones elsewhere, with test money, and you can't check that from this repository.
- **No real assistant.** Nothing here shows how often an assistant makes the offer, or opens the link.
- **No real passkey device.** The sign-in is tested with keys that the tests make themselves.
- **No security review by an outside firm.**
- **Not byte for byte what is installed.** We take this copy out of a larger private repository with a script, and leave out what this program doesn't use. So a program that you build here isn't the same file as one that AXP installs.

## Licence

Copyright 2026 Akshat Gada. Apache License 2.0, see [LICENSE](LICENSE). The packages that a built program contains keep their own licences: [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
