const { DatabaseSync } = require('node:sqlite');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const actions = ['opened', 'liked', 'commented', 'saved'];
const exposureSql = `
  CREATE TABLE IF NOT EXISTS feed_exposures (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    day TEXT NOT NULL DEFAULT (date('now')),
    seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    opened_at TEXT,
    features TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id, day)
  );
  CREATE INDEX IF NOT EXISTS idx_feed_exposures_day ON feed_exposures(day);
`;

function sequenceFeatures(history, target, position = 1) {
  const features = [1, Math.min(1, Math.log2(position) / 7), Number(target.work_type === 'artwork')];
  const tags = new Set(target.tags);
  // Separate recent actions from older ones so their weights are learned independently.
  const windows = [history.slice(0, 8), history.slice(8, 24), history.slice(24)];
  for (const action of actions) {
    for (const window of windows) {
      const matching = window.filter(event => event.action === action);
      const overlap = matching.filter(event => event.tags.some(tag => tags.has(tag))).length;
      const sameAuthor = matching.filter(event => event.user_id === target.user_id).length;
      features.push(Math.log1p(overlap) / 4, Math.log1p(sameAuthor) / 4);
    }
  }
  return features;
}

function probability(weights, features) {
  const score = weights.reduce((sum, weight, index) => sum + weight * features[index], 0);
  return 1 / (1 + Math.exp(-score));
}

function fitWeights(train, actionIndex, rate, featureCount) {
  const weights = Array(featureCount).fill(0);
  weights[0] = Math.log(rate / (1 - rate));
  for (let epoch = 0; epoch < 24; epoch++) {
    const gradient = weights.map(() => 0);
    for (const row of train) {
      const error = probability(weights, row.features) - row.labels[actionIndex];
      for (let index = 0; index < featureCount; index++) gradient[index] += error * row.features[index];
    }
    weights.forEach((value, index) => {
      weights[index] -= 2 * (gradient[index] / train.length + (index ? 0.001 * value : 0));
    });
  }
  return weights;
}

function fitModel(samples) {
  const days = [...new Set(samples.map(sample => sample.day))];
  if (samples.length < 200 || days.length < 2) return null;
  const boundary = days[Math.max(1, Math.floor(days.length * 0.75))];
  const train = samples.filter(sample => sample.day < boundary);
  const validation = samples.filter(sample => sample.day >= boundary);
  if (train.length < 100 || validation.length < 40) return null;
  const weights = actions.map((_, actionIndex) => {
    const rate = train.filter(row => row.labels[actionIndex]).length / train.length;
    if (rate < 5 / train.length || rate > 1 - 5 / train.length) return null;
    if (!validation.some(row => row.labels[actionIndex]) || !validation.some(row => !row.labels[actionIndex])) return null;
    const weights = fitWeights(train, actionIndex, rate, train[0].features.length);
    const baseline = fitWeights(train, actionIndex, rate, 3);
    const loss = weights => validation.reduce((sum, row) => {
      const p = Math.min(0.999999, Math.max(0.000001, probability(weights, row.features)));
      return sum - Math.log(row.labels[actionIndex] ? p : 1 - p);
    }, 0);
    return loss(weights) < loss(baseline) ? weights : null;
  });
  return weights.some(Boolean) ? weights : null;
}

function trainFromExposures(databasePath) {
  const db = new DatabaseSync(databasePath, { readOnly:true });
  try {
    db.exec('PRAGMA busy_timeout=2000');
    const rows = db.prepare(`
      SELECT e.day, e.features,
        e.opened_at IS NOT NULL AS opened,
        EXISTS (SELECT 1 FROM post_likes l WHERE l.user_id=e.user_id AND l.post_id=e.post_id
          AND l.create_time>=e.seen_at AND l.create_time<date(e.day,'+1 day')) AS liked,
        EXISTS (SELECT 1 FROM comments c WHERE c.user_id=e.user_id AND c.post_id=e.post_id
          AND c.create_time>=e.seen_at AND c.create_time<date(e.day,'+1 day')) AS commented,
        EXISTS (SELECT 1 FROM favorites f WHERE f.user_id=e.user_id AND f.post_id=e.post_id
          AND f.create_time>=e.seen_at AND f.create_time<date(e.day,'+1 day')) AS saved
      FROM feed_exposures e JOIN users u ON u.id=e.user_id AND u.status=0 AND u.role<>'ai'
      JOIN posts p ON p.id=e.post_id AND p.status=0
      WHERE e.day>=date('now','-60 days') AND e.day<date('now')
      ORDER BY e.day DESC, e.seen_at DESC LIMIT 20000
    `).all().reverse();
    return fitModel(rows.map(row => ({
      day:row.day, features:JSON.parse(row.features), labels:actions.map(action => Number(row[action]))
    })));
  } finally {
    db.close();
  }
}

function createFeedRecommendation(db, databasePath) {
  db.exec(exposureSql);
  const historyQuery = db.prepare(`
    WITH events AS (
      SELECT post_id, opened_at AS happened_at, 'opened' AS action FROM feed_exposures
        WHERE user_id=$viewer AND opened_at IS NOT NULL
      UNION ALL SELECT post_id, create_time, 'liked' FROM post_likes WHERE user_id=$viewer
      UNION ALL SELECT post_id, create_time, 'commented' FROM comments WHERE user_id=$viewer
      UNION ALL SELECT post_id, create_time, 'saved' FROM favorites WHERE user_id=$viewer
    )
    SELECT p.id, p.user_id, events.action,
      (SELECT json_group_array(tag_id) FROM post_tags WHERE post_id=p.id) AS tags
    FROM events JOIN posts p ON p.id=events.post_id AND p.status=0 AND p.user_id<>$viewer
    JOIN users author ON author.id=p.user_id AND author.status=0
    WHERE events.happened_at>=datetime('now','-90 days')
    GROUP BY p.id, events.action
    ORDER BY MAX(events.happened_at) DESC, p.id DESC, events.action LIMIT 50
  `);
  const recentHistory = viewer => historyQuery.all({viewer}).map(row => ({...row, tags:JSON.parse(row.tags)}));
  const exposureDays = db.prepare(`
    SELECT COUNT(DISTINCT e.post_id) AS total FROM feed_exposures e
    JOIN posts p ON p.id=e.post_id AND p.status=0
    JOIN users author ON author.id=p.user_id AND author.status=0
    WHERE e.user_id=? AND e.day>=date('now','-90 days')
  `);
  const getPost = db.prepare(`
    SELECT p.user_id,p.work_type,(SELECT json_group_array(tag_id) FROM post_tags WHERE post_id=p.id) AS tags
    FROM posts p JOIN users u ON u.id=p.user_id AND u.status=0
    WHERE p.id=? AND p.status=0 AND p.user_id<>?
  `);
  const insert = db.prepare(`
    INSERT INTO feed_exposures (user_id,post_id,features,position) VALUES (?,?,?,?)
    ON CONFLICT (user_id,post_id,day) DO NOTHING
  `);
  const open = db.prepare(`
    UPDATE feed_exposures SET opened_at=CURRENT_TIMESTAMP
    WHERE user_id=? AND post_id=? AND day=date('now') AND opened_at IS NULL
  `);
  const seenToday = db.prepare(`
    SELECT 1 FROM feed_exposures WHERE user_id=? AND post_id=? AND day=date('now')
  `);
  const prune = db.prepare("DELETE FROM feed_exposures WHERE day<date('now','-90 days')");
  let model = null;
  let worker;
  let parsedHistory;
  let lastHistoryJson;

  db.function('feed_sequence_score', (historyJson, authorId, workType, tags) => {
    if (!model || !historyJson) return null;
    if (historyJson !== lastHistoryJson) {
      parsedHistory = JSON.parse(historyJson);
      lastHistoryJson = historyJson;
    }
    const features = sequenceFeatures(parsedHistory, { user_id:authorId, work_type:workType, tags:JSON.parse(tags) });
    const predictions = model.filter(Boolean).map(weights => {
      const probabilityWithHistory = probability(weights, features);
      const baseline = probability(weights.slice(0,3), features);
      return (probabilityWithHistory - baseline) / Math.max(0.000001, 1 - baseline);
    });
    return 10 * predictions.reduce((sum, value) => sum + value, 0) / predictions.length;
  });

  function train() {
    if (worker) return;
    prune.run();
    worker = new Worker(__filename, { workerData:databasePath });
    worker.on('message', weights => { model = weights; });
    worker.on('error', error => { model = null; console.warn('Feed model training:', error.message); });
    worker.on('exit', () => { worker = null; });
    worker.unref();
  }
  train();
  setInterval(train, 60 * 60 * 1000).unref();

  return {
    historyForRanking(viewer) {
      if (!model || !viewer || exposureDays.get(viewer).total < 20) return null;
      const history = recentHistory(viewer);
      return new Set(history.map(event => event.id)).size >= 5 ? JSON.stringify(history) : null;
    },
    record(viewer, events) {
      let history;
      for (const { postId, position, opened } of events) {
        if (!seenToday.get(viewer, postId)) {
          const post = getPost.get(postId, viewer);
          if (!post) continue;
          history ??= recentHistory(viewer);
          const features = sequenceFeatures(history, {...post, tags:JSON.parse(post.tags)}, position);
          insert.run(viewer, postId, JSON.stringify(features), position);
        }
        if (opened) open.run(viewer, postId);
      }
    }
  };
}

if (isMainThread) module.exports = { createFeedRecommendation, fitModel, sequenceFeatures };
else parentPort.postMessage(trainFromExposures(workerData));
