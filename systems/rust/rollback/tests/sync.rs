use rollback::fixed::Fx;
use rollback::net::{play, Conditions};

#[test]
fn square_roots_are_exact_to_the_last_bit() {
    for i in 0..60_000 {
        let v = Fx(i * 7 + 1);
        let r = v.sqrt().0 as i64;
        let n = (v.0 as i64) << 16;
        assert!(r * r <= n && (r + 1) * (r + 1) > n, "sqrt of {}", v.0);
    }
}

#[test]
fn both_peers_agree_on_every_confirmed_frame() {
    for (seed, conditions) in [
        Conditions { delay: 1, jitter: 0, loss: 0 },
        Conditions { delay: 3, jitter: 2, loss: 5 },
        Conditions { delay: 6, jitter: 5, loss: 20 },
        Conditions { delay: 9, jitter: 6, loss: 40 },
    ]
    .into_iter()
    .enumerate()
    {
        for run in 0..25 {
            let peers = play(3000, conditions, 77 + run * 13 + seed as u64, |_, _| {});
            for peer in &peers {
                assert_eq!(peer.desync, None, "desync at delay {} loss {}", conditions.delay, conditions.loss);
                assert!(peer.confirmed() > 600, "the match hardly moved: {}", peer.confirmed());
            }
        }
    }
}

#[test]
fn bad_guesses_really_do_roll_back() {
    let mut longest = 0;
    let mut total = 0;
    play(3000, Conditions { delay: 5, jitter: 3, loss: 10 }, 5, |_, tick| {
        longest = longest.max(tick.reports[0].rolled_back);
        total += (tick.reports[0].rolled_back > 0) as u32;
    });
    println!("{total} rollbacks in 3000 frames, longest {longest}");
    assert!(total > 100 && longest >= 4 && longest <= rollback::session::MAX_PREDICTION);
}

#[test]
fn a_perfect_line_never_stalls() {
    play(2000, Conditions { delay: 1, jitter: 0, loss: 0 }, 9, |_, tick| assert!(!tick.reports[0].stalled));
}
