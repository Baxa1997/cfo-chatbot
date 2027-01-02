"""
Measures the knowledge search: `npm run eval:search`.
--words leaves the model out, --misses lists the questions that failed in the tuning half.
"""

import argparse
import asyncio
from collections import Counter

from cases import DOCUMENTS, QUESTIONS

from cfo_chatbot.config import load_settings
from cfo_chatbot.db import Db, new_id, now
from cfo_chatbot.embed import MODEL, LocalEmbedder
from cfo_chatbot.search import KnowledgeIndex


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--words", action="store_true")
    parser.add_argument("--misses", action="store_true")
    options = parser.parse_args()

    db = Db(None)
    project = db.create_assistant(name="Evaluation")["id"]
    for title, content in DOCUMENTS.values():
        entry = {"id": new_id(), "assistant_id": project, "kind": "text", "title": title, "content": content}
        db.insert("knowledge", {**entry, "status": "published", "updated_at": now()})
    settings = load_settings()
    embedder = None if options.words else LocalEmbedder(MODEL, settings.data_dir / "models", settings.hf_endpoint)
    index = KnowledgeIndex(db, embedder)
    index.start()
    while index.status(project)["state"] == "preparing":  # noqa: ASYNC110
        await asyncio.sleep(0.2)
    print(f"Search by meaning: {index.status(project)['state']}")

    # Every other question is held out: settings are chosen on the first half and reported on the second.
    for name, questions in (("tuning", QUESTIONS[::2]), ("held out", QUESTIONS[1::2])):
        asked, first, six = Counter[str](), Counter[str](), Counter[str]()
        for group, question, document in questions:
            titles = [passage.title for passage in await index.search(project, question)]
            title = DOCUMENTS[document][0]
            for key in (group, "all"):
                asked[key] += 1
                first[key] += titles[:1] == [title]
                six[key] += title in titles
            if title not in titles and options.misses and name == "tuning":
                print(f"  missed: {question}")
        print(f"\n{name}")
        for key, n in asked.items():
            print(f"  {key:15} first {first[key]:2}/{n}   in the top six {six[key]:2}/{n}")
    if embedder:
        embedder.close()


asyncio.run(main())
