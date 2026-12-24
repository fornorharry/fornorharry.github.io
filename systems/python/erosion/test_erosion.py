"""python test_erosion.py"""
import math
import unittest

import erosion


class Erosion(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.size = 96
        cls.before = erosion.raw_terrain(cls.size, 3)
        cls.after = cls.before[:]
        cls.flow = erosion.erode(cls.after, cls.size, 5000, 3)

    def test_rock_is_moved_not_made(self):
        lost = (sum(self.before) - sum(self.after)) / sum(self.before)
        self.assertGreaterEqual(lost, -1e-6)  # drops can carry some off the map, never add any
        self.assertLess(lost, 0.25)

    def test_no_holes_or_spikes(self):
        self.assertTrue(all(math.isfinite(h) for h in self.after))
        self.assertGreater(min(self.after), -0.05)
        self.assertLess(max(self.after), 1.05)

    def test_water_gathers_into_rivers(self):
        busiest = sorted(self.flow, reverse=True)
        top = sum(busiest[: len(busiest) // 20]) / sum(busiest)
        self.assertGreater(top, 0.2)  # 5% of the ground carries over a fifth of the water

    def test_same_seed_same_mountains(self):
        again = self.before[:]
        erosion.erode(again, self.size, 500, 3)
        twice = self.before[:]
        erosion.erode(twice, self.size, 500, 3)
        self.assertEqual(again, twice)


if __name__ == "__main__":
    unittest.main()
