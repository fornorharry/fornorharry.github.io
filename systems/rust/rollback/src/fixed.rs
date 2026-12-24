//! 16.16 fixed-point numbers.
//!
//! Rollback only works if both machines compute exactly the same game. Floats can differ
//! between CPUs and compilers, so the game never uses them.
use std::ops::{Add, AddAssign, Div, Mul, Neg, Sub, SubAssign};

#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Fx(pub i32);

impl Fx {
    pub const ZERO: Fx = Fx(0);
    pub const ONE: Fx = Fx(1 << 16);

    pub const fn int(v: i32) -> Fx {
        Fx(v << 16)
    }
    /// `Fx::ratio(3, 4)` is 0.75.
    pub const fn ratio(a: i32, b: i32) -> Fx {
        Fx((((a as i64) << 16) / b as i64) as i32)
    }
    pub fn sqrt(self) -> Fx {
        if self.0 <= 0 {
            return Fx::ZERO;
        }
        // Newton's method on the 48-bit value, in whole numbers.
        let n = (self.0 as u64) << 16;
        let mut x = 1u64 << ((64 - n.leading_zeros()).div_ceil(2));
        loop {
            let next = (x + n / x) / 2;
            if next >= x {
                return Fx(x as i32);
            }
            x = next;
        }
    }
    pub fn to_f32(self) -> f32 {
        self.0 as f32 / 65536.0
    }
}
impl Add for Fx {
    type Output = Fx;
    fn add(self, o: Fx) -> Fx {
        Fx(self.0.wrapping_add(o.0))
    }
}
impl Sub for Fx {
    type Output = Fx;
    fn sub(self, o: Fx) -> Fx {
        Fx(self.0.wrapping_sub(o.0))
    }
}
impl Mul for Fx {
    type Output = Fx;
    fn mul(self, o: Fx) -> Fx {
        Fx(((self.0 as i64 * o.0 as i64) >> 16) as i32)
    }
}
impl Div for Fx {
    type Output = Fx;
    fn div(self, o: Fx) -> Fx {
        Fx((((self.0 as i64) << 16) / o.0 as i64) as i32)
    }
}
impl Neg for Fx {
    type Output = Fx;
    fn neg(self) -> Fx {
        Fx(-self.0)
    }
}
impl AddAssign for Fx {
    fn add_assign(&mut self, o: Fx) {
        *self = *self + o;
    }
}
impl SubAssign for Fx {
    fn sub_assign(&mut self, o: Fx) {
        *self = *self - o;
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Hash, Debug)]
pub struct V2 {
    pub x: Fx,
    pub y: Fx,
}

impl V2 {
    pub const fn new(x: Fx, y: Fx) -> V2 {
        V2 { x, y }
    }
    pub fn dot(self, o: V2) -> Fx {
        self.x * o.x + self.y * o.y
    }
    pub fn len(self) -> Fx {
        self.dot(self).sqrt()
    }
    pub fn scale(self, s: Fx) -> V2 {
        V2::new(self.x * s, self.y * s)
    }
    pub fn unit(self) -> V2 {
        let l = self.len();
        if l.0 < 16 {
            V2::new(Fx::ONE, Fx::ZERO)
        } else {
            V2::new(self.x / l, self.y / l)
        }
    }
}
impl Add for V2 {
    type Output = V2;
    fn add(self, o: V2) -> V2 {
        V2::new(self.x + o.x, self.y + o.y)
    }
}
impl Sub for V2 {
    type Output = V2;
    fn sub(self, o: V2) -> V2 {
        V2::new(self.x - o.x, self.y - o.y)
    }
}
