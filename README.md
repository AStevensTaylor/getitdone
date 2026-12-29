<img src="assets/icon.svg" width="64" height="64" alt="">

# GetItDone

A to-do list that checks your work. One small server holds your tasks and photos and serves the app, which you open in a browser or install on your phone's home screen.

- **One-off tasks**, with or without a due time. They stay on the list, overdue, until you deal with them.
- **Repeating tasks**: every day, weekday, week, two weeks or month. Finishing, skipping or missing one adds the next.
- **Photo checks**: a vision model on your own hardware decides whether your photo meets the standard you wrote.
- **Before and after checks**: take a photo before you start, and the finished photo is compared with it.
- **Steps**: "Break it down" splits a task into a checklist. With a before photo, or a finished photo that failed, the steps are about what's in the picture. Any step can ask for its own photo, which has to pass before the task can be finished.

## Run it

You need Node 26 or later.

```sh
npm install
cp .env.example .env   # then edit it
npm start              # http://localhost:4100
```

To use it from your phone, set `APP_PASSWORD` and `HOST=0.0.0.0` in `.env`, then open `http://<server address>:4100`. Traffic is plain HTTP, so away from a network you trust, put it behind HTTPS or a VPN.

## The vision model

Any server with an OpenAI-style chat API and an image-capable model works.

| Server | `VISION_URL` | `VISION_MODEL` |
|---|---|---|
| Strata | `http://<address>:<port>/v1` | the `model` that `/health` shows |
| Ollama | `http://localhost:11434/v1` | `qwen4:35b-a3b` |

Set `VISION_API_KEY` if the server needs a key. With Ollama, give the model room for two photos: `OLLAMA_CONTEXT_LENGTH=16384`.

Photos go only to that server. If it's off, they wait, and are checked within a minute of it coming back. A task then counts as done from when you sent the photo.

## How repeats work

- The next one shows straight away, but opens only once the last one's due time has passed.
- A daily or weekday task counts as missed 12 hours after it's due, others after 24 hours. Missed runs don't pile up.
- Steps carry over to the next one, unticked. Steps worked out from a photo don't, as they were about that day's mess.
- Editing a repeating task changes the ones after it too. Deleting it stops the repeats.

## Your data

Everything is in `data/` (`DATA_DIR`): one SQLite file and a folder of photos. Back up the whole folder with the server stopped. Photos are shrunk on your device before they're sent, which also removes their location. Deleting a task deletes its photos.

## Work on it

```sh
npm run dev     # restarts on changes
npm test
npm run check   # types
```

`server/schedule.ts` works out due dates, `store.ts` keeps the data, `checker.ts` runs the photo queue, `vision.ts` talks to the model and `app.ts` is the API. The client is plain JavaScript in `public/`, with no build step.
