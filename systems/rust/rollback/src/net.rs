//! A bad network, two players who mash buttons, and a match between them.
use crate::game::{Input, State};
use crate::session::{Packet, Report, Session};

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 32) as u32
    }
    pub fn chance(&mut self, percent: u32) -> bool {
        self.next() % 100 < percent
    }
}

#[derive(Clone, Copy)]
pub struct Conditions {
    /// One-way delay in frames.
    pub delay: u32,
    /// Extra random delay, which also reorders packets.
    pub jitter: u32,
    /// Percent of packets lost.
    pub loss: u32,
}

/// Circles the other ball and dashes in, from what this peer can see.
pub fn bot(rng: &mut Rng, state: &State, me: usize, last: Input) -> Input {
    if !rng.chance(18) {
        return Input(last.0 & !Input::DASH);
    }
    let (mine, theirs) = (state.balls[me].at, state.balls[1 - me].at);
    // Near the edge, head for the middle instead.
    let danger = mine.len().0 > (14 << 16) && rng.chance(80);
    let (dx, dy) = if danger { (-mine.x.0, -mine.y.0) } else { (theirs.x.0 - mine.x.0, theirs.y.0 - mine.y.0) };
    // Come in from the side as often as head on.
    let (dx, dy) = match rng.next() % 5 {
        0 if !danger => (-dy, dx),
        1 if !danger => (dy, -dx),
        _ => (dx, dy),
    };
    let mut buttons = 0;
    if dx.abs() > dy.abs() / 3 {
        buttons |= if dx > 0 { Input::RIGHT } else { Input::LEFT };
    }
    if dy.abs() > dx.abs() / 3 {
        buttons |= if dy > 0 { Input::DOWN } else { Input::UP };
    }
    if rng.chance(if danger { 20 } else { 45 }) {
        buttons |= Input::DASH;
    }
    Input(buttons)
}

pub struct Tick {
    pub states: [State; 2],
    pub reports: [Report; 2],
}

/// Plays a match and calls `watch` after every tick.
pub fn play(ticks: u32, conditions: Conditions, seed: u64, mut watch: impl FnMut(u32, &Tick)) -> [Session; 2] {
    let mut rng = Rng(seed | 1);
    let mut peers = [Session::new(0), Session::new(1)];
    let mut flying: Vec<(u32, usize, Packet)> = Vec::new();
    let mut held = [Input::default(); 2];
    for now in 0..ticks {
        let mut i = 0;
        while i < flying.len() {
            if flying[i].0 <= now {
                let (_, to, packet) = flying.swap_remove(i);
                peers[to].receive(&packet);
            } else {
                i += 1;
            }
        }
        let mut reports = [Report::default(); 2];
        for me in 0..2 {
            held[me] = bot(&mut rng, &peers[me].state, me, held[me]);
            reports[me] = peers[me].tick(held[me]);
            if !rng.chance(conditions.loss) {
                let late = conditions.delay + if conditions.jitter > 0 { rng.next() % (conditions.jitter + 1) } else { 0 };
                flying.push((now + late.max(1), 1 - me, peers[me].packet()));
            }
        }
        watch(now, &Tick { states: [peers[0].state, peers[1].state], reports });
    }
    peers
}
