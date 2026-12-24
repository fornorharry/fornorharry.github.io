//! Plays a match over a bad connection and writes it as JSON for the website's viewer.
//!   cargo run --release > trace.json
use rollback::net::{play, Conditions};

fn main() {
    // About 130 ms round trip with jitter, and 1 packet in 8 lost.
    let conditions = Conditions { delay: 4, jitter: 3, loss: 12 };
    let mut rows = Vec::new();
    play(1500, conditions, 2024, |_, tick| {
        let mut row = Vec::new();
        for peer in 0..2 {
            for ball in &tick.states[peer].balls {
                row.push(format!("{:.2}", ball.at.x.to_f32()));
                row.push(format!("{:.2}", ball.at.y.to_f32()));
            }
            row.push(tick.reports[peer].rolled_back.to_string());
            row.push((tick.reports[peer].stalled as u8).to_string());
            row.push(tick.states[peer].balls[0].score.to_string());
            row.push(tick.states[peer].balls[1].score.to_string());
        }
        rows.push(format!("[{}]", row.join(",")));
    });
    println!("{{\"delay\":{},\"jitter\":{},\"loss\":{},\"ticks\":[{}]}}", conditions.delay, conditions.jitter, conditions.loss, rows.join(",\n"));
}
