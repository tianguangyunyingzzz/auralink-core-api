const fields = require('./archive-fields.json');
const limits = {personal:1, work:10, master:5};
const privateFields = new Set(['授权确认','作者本人确认','备注','著作权','高清原图文件名']);

module.exports = function createArchiveHandler({db, readBody, sendJson, requireUser}) {
  db.exec(`CREATE TABLE IF NOT EXISTS expert_archives (
    id INTEGER PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL, payload TEXT NOT NULL, image TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', revision INTEGER NOT NULL DEFAULT 1
  )`);
  const get = db.prepare('SELECT * FROM expert_archives WHERE id=?');
  return async function handle(req,res) {
    const user = requireUser(req,res);
    if (!user) return;
    const admin = user.role === 'admin';
    const fail = (code,message) => sendJson(res,code,code,message);
    if (req.method === 'GET') {
      const rows = db.prepare("SELECT a.*,u.nickname FROM expert_archives a JOIN users u ON u.id=a.owner WHERE a.owner=? OR ? OR a.status='published' ORDER BY a.id DESC").all(user.id,Number(admin));
      const items = rows.map(({payload,...record}) => {
        const values = JSON.parse(payload);
        if (!admin && record.owner !== user.id) {
          for (const key of Object.keys(values)) {
            if (record.kind === 'personal' ? !['标准姓名','艺名、字号、斋号、曾用名'].includes(key) : privateFields.has(key)) delete values[key];
          }
        }
        return {...record,values};
      });
      return sendJson(res,200,200,'获取成功',{fields,items});
    }
    const body = await readBody(req);
    const existing = body.id ? get.get(Number(body.id)) : null;
    if (body.id && !existing) return fail(404,'档案不存在');
    if (existing && existing.revision !== body.revision) return fail(409,'档案已有更新，请刷新后重试');
    if (req.method === 'PATCH') {
      if (!admin) return fail(403,'仅管理员可审核');
      if (!existing || existing.status !== 'pending' || !['published','returned'].includes(body.status)) return fail(400,'审核状态有误');
      db.prepare('UPDATE expert_archives SET status=?,revision=revision+1 WHERE id=?').run(body.status,existing.id);
    } else if (req.method === 'POST') {
      const kind = body.kind;
      if (!Object.hasOwn(fields,kind)) return fail(400,'请选择档案类型');
      if (existing && (existing.owner !== user.id || existing.kind !== kind)) return fail(403,'只能编辑自己的档案');
      const values = {};
      for (const field of fields[kind]) {
        const value = body.values?.[field.label] ?? '';
        if (typeof value !== 'string' || value.length > 5000 || (field.required && !value.trim()) || (value && field.options && !field.options.includes(value))) return fail(400,'请核对'+field.label);
        values[field.label] = value.trim();
      }
      const image = body.image ?? '';
      if (typeof image !== 'string') return fail(400,'作品图片格式有误');
      if ((kind === 'work' || image) && !/^\/uploads\/\d+-[a-f0-9-]+\.(jpg|jpeg|png|webp|gif)$/i.test(image)) return fail(400,'请上传作品原图');
      if (existing) db.prepare("UPDATE expert_archives SET payload=?,image=?,status='pending',revision=revision+1 WHERE id=?").run(JSON.stringify(values),image,existing.id);
      else {
        const {n} = db.prepare('SELECT count(*) n FROM expert_archives WHERE owner=? AND kind=?').get(user.id,kind);
        if (n >= limits[kind]) return fail(409,'已达到登记数量，可编辑已有档案');
        db.prepare('INSERT INTO expert_archives(owner,kind,payload,image) VALUES(?,?,?,?)').run(user.id,kind,JSON.stringify(values),image);
      }
    } else return fail(405,'不支持的操作');
    return sendJson(res,200,200,'已保存');
  };
};
