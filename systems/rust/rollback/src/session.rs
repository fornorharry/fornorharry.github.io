//! Rollback for one peer.
//!
//! The peer never waits for the network. Each frame it guesses the other player's input
//! (whatever they pressed last), steps the game and draws it. When the real input arrives
//! and the guess was wrong, it goes back to the last frame it was sure of, puts the right
//! input in, and re-plays up to now, all within one frame.
use crate::game::{Input, State};

/// How far ahead of the last confirmed frame a peer may run before it has to pause.
pub const MAX_PREDICTION: u32 = 12;
/// Local input is held back this long, which hides that much latency for free.
pub const INPUT_DELAY: u32 = 2;
const RING: usize = 64;

/// Recent inputs, sent again and again until acknowledged, so losing a packet costs nothing.
#[derive(Clone, Debug)]
pub struct Packet {
    pub first: u32,
    pub inputs: Vec<Input>,
    pub ack: u32,
    /// The sender's newest confirmed frame and its checksum.
    pub confirmed: (u32, u32),
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Report {
    /// Frames re-simulated this tick. 0 when the guess was right.
    pub rolled_back: u32,
    pub stalled: bool,
}

pub struct Session {
    me: usize,
    pub state: State,
    saved: [State; RING],
    inputs: [[Input; RING]; 2],
    /// Inputs known for frames `0..known[player]`.
    known: [u32; 2],
    acked: u32,
    /// The first frame that was simulated with a wrong guess.
    wrong_from: Option<u32>,
    checksums: [(u32, u32); RING],
    pub desync: Option<u32>,
}

impl Session {
    pub fn new(me: usize) -> Session {
        Session {
            me,
            state: State::new(),
            saved: [State::new(); RING],
            inputs: [[Input::default(); RING]; 2],
            // Nobody can press anything during the first INPUT_DELAY frames.
            known: [INPUT_DELAY; 2],
            acked: 0,
            wrong_from: None,
            checksums: [(0, State::new().checksum()); RING],
            desync: None,
        }
    }

    /// Everything before this frame can never change again.
    pub fn confirmed(&self) -> u32 {
        self.known[0].min(self.known[1]).min(self.state.frame)
    }

    fn input(&self, player: usize, frame: u32) -> Input {
        let last = self.known[player].saturating_sub(1);
        self.inputs[player][frame.min(last) as usize % RING]
    }

    pub fn receive(&mut self, packet: &Packet) {
        let them = 1 - self.me;
        self.acked = self.acked.max(packet.ack);
        for (i, &input) in packet.inputs.iter().enumerate() {
            let frame = packet.first + i as u32;
            if frame != self.known[them] {
                continue; // Already had it, or there's a gap that a later packet will fill.
            }
            let guess = self.input(them, frame);
            self.inputs[them][frame as usize % RING] = input;
            self.known[them] += 1;
            if frame < self.state.frame && guess != input && self.wrong_from.is_none() {
                self.wrong_from = Some(frame);
            }
        }
        let (frame, theirs) = packet.confirmed;
        let (at, mine) = self.checksums[frame as usize % RING];
        if at == frame && frame < self.confirmed() && mine != theirs && self.desync.is_none() {
            self.desync = Some(frame);
        }
    }

    fn advance(&mut self) {
        let frame = self.state.frame;
        self.saved[frame as usize % RING] = self.state;
        self.state.step([self.input(0, frame), self.input(1, frame)]);
    }

    /// Runs one frame with the local player's buttons.
    pub fn tick(&mut self, local: Input) -> Report {
        let mut report = Report::default();
        let now = self.state.frame;
        if let Some(frame) = self.wrong_from.take() {
            self.state = self.saved[frame as usize % RING];
            while self.state.frame < now {
                self.advance();
            }
            report.rolled_back = now - frame;
        }
        if now >= self.known[1 - self.me] + MAX_PREDICTION {
            report.stalled = true;
        } else {
            let target = now + INPUT_DELAY;
            if target == self.known[self.me] {
                self.inputs[self.me][target as usize % RING] = local;
                self.known[self.me] += 1;
            }
            self.advance();
        }
        // Checksum every frame that has just become final.
        let sure = self.confirmed();
        for frame in sure.saturating_sub(MAX_PREDICTION + 2)..sure {
            self.checksums[frame as usize % RING] = (frame, self.saved[frame as usize % RING].checksum());
        }
        report
    }

    pub fn packet(&self) -> Packet {
        let known = self.known[self.me];
        let first = self.acked.max(known.saturating_sub(RING as u32 / 2));
        let sure = self.confirmed().saturating_sub(1);
        Packet {
            first,
            inputs: (first..known).map(|f| self.inputs[self.me][f as usize % RING]).collect(),
            ack: self.known[1 - self.me],
            confirmed: (sure, self.saved[sure as usize % RING].checksum()),
        }
    }
}
