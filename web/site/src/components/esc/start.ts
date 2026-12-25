// The prototypes named as a place to start: on the home page (the first of them) and on /esc-zine99/ (both).
// Picked by playing them, on a computer and at the size of a phone. Each shows at once what to do, has its buttons
// on the screen, and moves from the first press. The pictures are frames of the prototypes themselves.
import { ESC, mediaUrl } from './esc';
import river480 from '../../assets/home/play-river-section-480.webp';
import river960 from '../../assets/home/play-river-section-960.webp';
import stacks480 from '../../assets/home/play-the-stacks-480.webp';
import stacks960 from '../../assets/home/play-the-stacks-960.webp';

const PICKS = [
  {
    game: 'heartstream', mode: 'river-section',
    say: 'Row a living raft down a river of blood, in time with the heart.',
    alt: 'The prototype being played: four blue rowers on a pale raft cross a red river, under dark red folds.',
    pictures: [river480, river960],
  },
  {
    game: 'endless-temple', mode: 'stacks',
    say: 'Follow the drifting sand through the shelves of the temple.',
    alt: 'The prototype being played: a figure in a brown robe walks past drawn bookshelves, with grains of sand in the air.',
    pictures: [stacks480, stacks960],
  },
];

export const START = PICKS.map((p) => {
  const game = ESC.games.find((g) => g.slug === p.game);
  const mode = game?.modes?.find((m) => m.key === p.mode);
  if (!game || !mode) throw new Error(`no prototype ${p.mode} of ${p.game} in esc.json: choose another place to start`);
  return { name: mode.name, game: game.title, say: p.say, alt: p.alt, pictures: p.pictures, href: mediaUrl(mode.play) };
});
