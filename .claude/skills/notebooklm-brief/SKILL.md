---
name: notebooklm-brief
description: Turn whatever the author gives (notes, a folder of Markdown, an HTML page, JSON, pasted text, a session summary, a chat) into one document, Markdown or PDF, to add as a source in a NotebookLM notebook so its Audio Overview (the podcast) can be listened to. Use when the author asks for a brief, a podcast, a listen, or a document to drop into NotebookLM.
---

# NotebookLM brief

All paths are relative to the repo root, your working directory. `.claude/skills/notebooklm-brief/brief.py`
is stdlib-only, runs on Python 3.10 or later, reads local files and sends nothing anywhere.

The goal is a document that sounds good read aloud. NotebookLM's Audio Overview turns its sources into
a conversation between two hosts. It does best with plain prose, a clear order, and a stated purpose.

## Steps

1. **Collect the material.** Use what the author named. If they said "everything since last time", find it
   yourself (git log, the session list, the documents) and write it down; do not guess at facts.
2. **Write for the ear, in one source file** (or several in a folder), before running the tool:
   - Start with what changed or what matters, then the detail. Say the date and the order things happened in.
   - Name every acronym and tool once in full. Say numbers in a sentence ("about forty percent"), not in a table.
   - Keep to facts the material supports. Label what is the author's own account, what the record shows, and
     what is inference, so the hosts do not blur them.
   - Read the real material, not just titles and one-line summaries. If the author named sessions, files or
     links, open each one and say what is actually in it. Do not fill a gap with a guess. Say plainly what
     could not be read.
   - Leave out keys, tokens, passwords and private contact details, always. When keys come up, say only
     where the author keeps them and that the assistant never sees the value. Never write anything that
     suggests a key was handed to an AI.
   - When the author corrects a fact (a date, a number, the meaning of their own phrase), fix the source
     file and say the correction at the top of the brief, so the hosts do not repeat the old version.
3. **Run the tool.**

   ```
   python .claude/skills/notebooklm-brief/brief.py <file-or-folder-or--> [more inputs] \
       --title "State of the studio, 20 November" \
       --focus "Cover what changed since the last brief, what is running now, and what needs a decision." \
       --format md --out <folder>
   ```

   `--format pdf` needs Chrome or Chromium (set `CHROME` to its path if it is not on PATH). Markdown
   needs nothing. `--focus` is printed at the top; NotebookLM's own "customize" box takes the same sentence.
4. **Check the result.** Open it, read the first screen, and confirm the word count the tool printed. It splits
   into volumes above 400,000 words (NotebookLM's per-source limit is 500,000).
5. **Hand it over.** Tell the author the path, and to add it in NotebookLM with Add source, then Audio Overview,
   pasting the focus sentence into Customize. Do not claim the podcast will say anything in particular.

## What the tool does to the text

Drops front matter, comments, images, links (keeps the words), bare web addresses and long code blocks;
turns tables into sentences; replaces dashes; puts each input under its own "Part" heading when there are
several; adds a contents list and a sources list with word counts. It does not summarize or rewrite.
That is your job in step 2.

## Limits

- Text, Markdown, HTML and JSON only. A PDF, Word file or image has to be turned into text first.
- Whatever goes into the document is whatever the author uploads to Google. Check with the author before
  including anything private that they did not hand you for this purpose.
- Tests: `python -m unittest discover -s .claude/skills/notebooklm-brief/tests`.
