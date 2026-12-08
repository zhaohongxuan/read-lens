// 词汇水平面板的样例段落(覆盖率与预览都用它)。自己写的,避免版权问题;约 180 词,正好填满预览框。
//
// 刻意让生词分布在各个档位:常见词撑起主体,再放入名次 4000~20000 的词
// (sway、treacherous、divulge、laconic、capricious…),这样每一档都能看到高亮变化。
// 旧样例几乎全是 8000 以内的词,选 8000 只剩 1 个高亮,看不出区别(踩过)。
// 实测(按词次的已掌握占比 / 高亮的不同词数):
//   1000: 59% / 71   3000: 72% / 49   5000: 80% / 36   8000: 87% / 24

export const SAMPLE_PASSAGE = `The old harbour town wakes slowly. Fishing boats sway against the pier, gulls circle the market, and the smell of salt drifts through narrow streets.

For centuries the harbour was a haven for smugglers, who exploited the treacherous coastline. Locals are courteous to strangers, yet reluctant to divulge much about their neighbours.

Tourism has largely supplanted fishing. Some welcome the prosperity; others lament that the town is becoming a picturesque replica of itself, its character slowly eroded by souvenir shops.

On the headland, the cliffs are riddled with caves and the heather is a muted purple. The wind carries an incessant, melancholy murmur from the reef below.

At dusk, an elderly fisherman offers a laconic verdict: the sea is capricious rather than cruel, and deserves a wary reverence. He has nearly drowned twice and sees no reason to embellish the story.

In the pub, the talk drifts from football to folklore. Someone mentions a ghostly ship that appears before storms; someone else dismisses the tale as apocryphal. Outside, the lighthouse sweeps its beam across the dark water, steadfast as ever.`;
