//! The game being synchronised: two balls on a round platform, each trying to knock the
//! other off. Small, but with collisions, dashes and rounds, it desyncs instantly if
//! anything is wrong.
use crate::fixed::{Fx, V2};

pub const ARENA: Fx = Fx::int(20);
pub const RADIUS: Fx = Fx::int(2);
const DASH_COOLDOWN: u16 = 45;
const RESPAWN: u16 = 60;

/// One player's buttons for one frame. One byte on the wire.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct Input(pub u8);

impl Input {
    pub const LEFT: u8 = 1;
    pub const RIGHT: u8 = 2;
    pub const UP: u8 = 4;
    pub const DOWN: u8 = 8;
    pub const DASH: u8 = 16;

    fn axis(self, minus: u8, plus: u8) -> i32 {
        (self.0 & plus != 0) as i32 - (self.0 & minus != 0) as i32
    }
    fn direction(self) -> V2 {
        V2::new(Fx::int(self.axis(Self::LEFT, Self::RIGHT)), Fx::int(self.axis(Self::UP, Self::DOWN)))
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Ball {
    pub at: V2,
    pub velocity: V2,
    pub cooldown: u16,
    pub score: u16,
}

/// Everything that decides what happens next. It's `Copy` and has no pointers, so saving a
/// frame is a small memcpy.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct State {
    pub frame: u32,
    pub balls: [Ball; 2],
    pub respawn: u16,
}

impl State {
    pub fn new() -> State {
        State { frame: 0, balls: [Self::spawn(0, 0), Self::spawn(1, 0)], respawn: 0 }
    }

    fn spawn(player: usize, score: u16) -> Ball {
        let side = if player == 0 { -1 } else { 1 };
        Ball { at: V2::new(Fx::int(9 * side), Fx::int(6 * side)), velocity: V2::default(), cooldown: 0, score }
    }

    pub fn step(&mut self, inputs: [Input; 2]) {
        self.frame += 1;
        if self.respawn > 0 {
            self.respawn -= 1;
            if self.respawn == 0 {
                self.balls = [Self::spawn(0, self.balls[0].score), Self::spawn(1, self.balls[1].score)];
            }
            return;
        }
        for (ball, input) in self.balls.iter_mut().zip(inputs) {
            let direction = input.direction();
            if direction != V2::default() {
                let push = direction.unit();
                ball.velocity = ball.velocity + push.scale(Fx::ratio(1, 34));
                if input.0 & Input::DASH != 0 && ball.cooldown == 0 {
                    ball.velocity = ball.velocity + push.scale(Fx::ratio(9, 20));
                    ball.cooldown = DASH_COOLDOWN;
                }
            }
            ball.cooldown = ball.cooldown.saturating_sub(1);
            ball.velocity = ball.velocity.scale(Fx::ratio(97, 100));
            ball.at = ball.at + ball.velocity;
        }
        let [a, b] = &mut self.balls;
        let apart = b.at - a.at;
        let distance = apart.len();
        if distance < RADIUS + RADIUS {
            let normal = apart.unit();
            let overlap = (RADIUS + RADIUS - distance) * Fx::ratio(1, 2);
            a.at = a.at - normal.scale(overlap);
            b.at = b.at + normal.scale(overlap);
            let closing = (a.velocity - b.velocity).dot(normal);
            if closing > Fx::ZERO {
                // More than elastic, so hits feel like hits.
                let kick = normal.scale(closing * Fx::ratio(13, 10));
                a.velocity = a.velocity - kick;
                b.velocity = b.velocity + kick;
            }
        }
        let out = [self.balls[0].at.len() > ARENA, self.balls[1].at.len() > ARENA];
        if out[0] || out[1] {
            for player in 0..2 {
                if out[1 - player] && !out[player] {
                    self.balls[player].score += 1;
                }
            }
            self.respawn = RESPAWN;
        }
    }

    /// FNV-1a over the whole state. Peers compare these to notice a desync.
    pub fn checksum(&self) -> u32 {
        let mut hash = 0x811c_9dc5u32;
        let mut eat = |v: u32| {
            for byte in v.to_le_bytes() {
                hash = (hash ^ byte as u32).wrapping_mul(0x0100_0193);
            }
        };
        eat(self.frame);
        eat(self.respawn as u32);
        for b in &self.balls {
            for v in [b.at.x, b.at.y, b.velocity.x, b.velocity.y] {
                eat(v.0 as u32);
            }
            eat(b.cooldown as u32 | (b.score as u32) << 16);
        }
        hash
    }
}
