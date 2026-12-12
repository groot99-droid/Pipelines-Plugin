import os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import brief

TABLE = "| Name | Cost |\n|---|---|\n| Vast | $0.19 |\n| Meshy | $100 |\n"


class Clean(unittest.TestCase):
    def test_table_becomes_sentences(self):
        t = brief.clean(TABLE)
        self.assertNotIn('|', t)
        self.assertIn('Vast: Cost $0.19.', t)

    def test_links_images_dashes_code(self):
        t = brief.clean("See [the docs](http://x.y/z) ![pic](a.png) a \u2014 b\n```\na\nb\nc\nd\n```\n")
        self.assertIn('See the docs', t)
        self.assertNotIn('http', t)
        self.assertNotIn('pic', t)
        self.assertNotIn('\u2014', t)
        self.assertIn('code listing of 4 lines', t)

    def test_frontmatter_and_comments_dropped(self):
        self.assertEqual(brief.clean("---\nk: v\n---\n<!-- x -->\nHello"), 'Hello')

    def test_json_becomes_a_list(self):
        t = brief.json_to_md('{"a": 1, "b": {"c": [2, 3]}}')
        self.assertIn('- a: 1', t)
        self.assertIn('c:', t)


class Build(unittest.TestCase):
    def test_md_output_and_split(self):
        with tempfile.TemporaryDirectory() as d:
            for n in 'ab':
                open(os.path.join(d, n + '.md'), 'w').write('# T\n' + 'word ' * 60)
            out = os.path.join(d, 'out')
            r = brief.main([d, '--title', 'Test', '--focus', 'Be brief', '--out', out, '--max-words', '100'])
            self.assertEqual(len(r), 2)                                # split into two volumes
            text = open(r[0][0]).read()
            self.assertIn('## What to focus on', text)
            self.assertIn('## Part 1: A', text)
            self.assertNotIn('\u2014', text)

    def test_single_source_has_no_wrapper(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'my-note.md')
            open(p, 'w').write('# Heading\nBody text.')
            r = brief.main([p, '--title', 'One', '--out', d])
            text = open(r[0][0]).read()
            self.assertNotIn('Part 1', text)
            self.assertIn('Body text.', text)

    def test_rejects_unsupported_and_oversize(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'x.exe')
            open(p, 'w').write('x')
            with self.assertRaises(SystemExit):
                brief.read_input(p)
            with self.assertRaises(SystemExit):
                brief.main([p, '--title', 't', '--max-words', '600000'])


if __name__ == '__main__':
    unittest.main()
