# Security

**Report a fault:** use "Report a vulnerability" under the "Security" tab of this repository. It isn't public there. Please don't write it into a public issue.

Test money only. Please don't use this program for real sales.

## What a publisher should know

1. **Your payment service is trusted.** If the service in `FACILITATOR_URL` says "paid", the data goes out. One that lies could give your data away. The setting begins with `https://x402.org/facilitator`. You can choose another.
2. **Set two Solana nodes of two operators** (`SOLANA_NODE`, `SOLANA_NODE_2`). With at least one, AXP's word alone never opens anything. With none, AXP is believed 10 times a day, and each time stands in your log. After the tenth nothing is sold until midnight UTC, because nobody could tell who has paid.
3. **Who has the link of a paid open gets that data,** for one hour after the payment. An assistant may share it. The data can also be copied, like anything that was sold.
4. **On Cloudflare's free plan a stranger can use up your day.** It ends at 100,000 requests to the program, or 100,000 to its storage objects, and some requests from outside need more than one of those. Then no offers and no sales until midnight UTC. In front of an existing website, set the route to "fail open" at Cloudflare, or your pages stop as well.
5. **Everybody who may edit Workers in your Cloudflare account** can read the locked data, use a key for live data, and change the wallet. So can Cloudflare.
6. **The program's own keys lie in its storage,** readable for the same people. It signs prices, receipts, reports of visits and what it tells AXP with them. They can't move money, but whoever has them can speak to AXP as your site.
7. **"ChatGPT" is only what a visitor calls itself.** This program doesn't check it, and a price that is made for it binds nobody. AXP decides whether a sponsor pays.
8. **A key for live data** is sent only to the address that you typed, and only if the program may call nothing but public addresses. The program looks for the key in what comes back, so that it isn't sold with the data. That is a net and not a wall: a source that writes the key in another form gets past it. Make a key for this alone, with the right to read and nothing else.
9. **The data page's own login counts on the browser and the passkey.** Whoever holds the wallet that is paid can let in the first device again, after the word in `START_AGAIN` was changed at Cloudflare.
10. **No refunds.** A payment on Solana can't be taken back by this program.
11. **During an install with the button, AXP has the whole new account,** for about an hour. A break-in at AXP in that hour could put in a false program. See "How it gets to a site" in the [README](README.md).
12. **If AXP's keys are stolen,** the thief can put false offer words on your pages and set prices above your lowest one, until AXP withdraws the key. Your site drops everything that key signed as soon as AXP's new list of keys reaches it, and the pages normally follow within about a minute, or two on an address of the site's own, where two caches keep a page's offer for a minute each. That holds also when the thief has used up the day's changes of your pages, for 20 changes a day beyond them. A thief with two stolen keys can use up those too: then the words of the second key stay until AXP sends its list again. If Cloudflare's storage refuses that change, or an older one may still be under way, your site tells AXP so, and AXP sends the list again until your site says that it stands. After failed messages that can take up to half an hour, and anybody can make some of them fail, also without a key. **One gap is left:** your site takes a change that has had 60 seconds, or that Cloudflare reported as failed, as over. If Cloudflare still delivers one after that, it can put old words back, and they stay until AXP sends something new. The keys give nobody data without a payment, except the 10 times a day in point 2. If AXP's root key is stolen, AXP can't put that right alone: you have to change `AXP_ROOT_KEY` in the settings of your site's Worker at Cloudflare. From then on nothing counts that the old one vouched for. We would tell you the new one.

## What is stored at your site, and for how long

All of it lies in your own Cloudflare account.

| What                                                                                                         | How long                                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Pages and locked data that are live                                                                          | Until you replace or delete them. What you delete stays for seven more days, so that you can take it back |
| Older versions                                                                                               | 90 days if they were live for more than a day, otherwise 7                                                |
| Your company's name and website                                                                              | No end. You can change them                                                                               |
| Files that were uploaded and never published                                                                 | A week                                                                                                    |
| Drafts                                                                                                       | 90 days                                                                                                   |
| The history: who did what, and when                                                                          | A year. With Cloudflare's login the people in it are email addresses                                      |
| The names of people who may sign in to the data page                                                         | No end. They stay when a device is removed                                                                |
| The devices that may sign in: name, passkey number and public key                                            | Until you remove the device                                                                               |
| Who is signed in, as a fingerprint                                                                           | 12 hours                                                                                                  |
| The wallet's signature that let in the first device                                                          | No end                                                                                                    |
| A key for live data, as plain text                                                                           | Until you remove it, and up to a week in a draft                                                          |
| The data of one open                                                                                         | Until an hour after the payment. Four days if it isn't clear whether it was paid                          |
| The record of each paid open: price, payment, receipt, times. No visitor stands in it                        | No end                                                                                                    |
| Opens that AXP asked a price for and nobody paid: price and times. No visitor stands in them                 | No end                                                                                                    |
| Our own lines in Cloudflare's log: errors, step times, each time AXP was believed. No visitor stands in them | As long as Cloudflare keeps your logs                                                                     |

This program doesn't store the network address or the browser name of a visitor. It sends them to AXP when somebody opens an address under `/.axp/o/`, also a made-up one.

## What we count as a fault

Data without a payment. A payment to another wallet or below the lowest price, unless it is for an open that got its price in the minute before you changed them. One payment that opens two things. Text from AXP, a sponsor or a visitor that runs as code. Locked data or a key in a log, an answer or an error. A way into the data page without a passkey that belongs there.
