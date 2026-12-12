import { VenueClient, XiaodaClient, XiaodaAuthRequiredError, getCourseXSemesters, searchCourseXPublic, getCourseXDetailPublic } from '@onethu/core';
import catalog from '../catalog.json';
import type { NodeSession } from '../node/session.js';
import type { ServiceOperation, OperationContext } from './types.js';

/** Direct adapters over the same clients as the graphical application. Every
 * submitted mutation receives a final account/consent/deadline guard. */
export function createSchoolServices(runtime: NodeSession): ServiceOperation[] {
  const { info, learn, helper, session } = runtime;
  const operations: ServiceOperation[] = [];
  const add = (name: string, permission: string, run: ServiceOperation['run'], authenticated = true) => {
    const def = catalog.find(op => op.name === name);
    if (!def) throw new Error(`CATALOG_ENTRY_MISSING:${name}`);
    operations.push({ ...def, permission, authenticated, run });
  };
  const bind = (prefix: string, target: any, names: Record<string,string>, permission: string, authenticated = true) => {
    for (const [name, method] of Object.entries(names)) add(`${prefix}.${name}`, permission, args => target[method](...args), authenticated);
  };
  add('session.status', 'user:read', () => runtime.status(), false);
  add('session.username', 'user:read', () => session.username || null);
  add('user.info', 'user:read', () => info.getUserInfo());
  bind('info', info, {
    schedule:'getSchedule', report:'getReport', exams:'getExams', deadlines:'getDeadlines', news:'getNews', newsDetail:'getNewsDetail',
    newsSub:'getNewsListBySubscription', searchNews:'searchNews', schoolCalendar:'getSchoolCalendar', classroomList:'getClassroomList',
    classroomState:'getClassroomState', invoices:'getInvoiceList', bankPayments:'getBankPayment', graduateIncome:'getGraduateIncome',
    dormScore:'getDormScore', physicalExam:'getPhysicalExamResult', assessmentList:'getAssessmentList',
  }, 'info:read');
  bind('card', info, {info:'getCardInfo',transactions:'getCardTransactions'}, 'card:read');
  bind('dorm', info, {eleRemainder:'getEleRemainder',elePayRecord:'getElePayRecord'}, 'dorm:read');
  bind('network', info, {balance:'getNetworkBalance',devices:'getOnlineDevices',deviceCount:'getNetworkDeviceCount',accountInfo:'getNetworkAccountInfo'}, 'network:read');
  bind('learn', learn, {semesters:'getSemesterIdList',groups:'getCourseGroups',bbsBoards:'getBbsBoards',bbsThread:'getBbsThread',bbsPosts:'getBbsThreadPosts'}, 'learn:read');
  add('learn.bbsThreads','learn:read', ([course, options = {}]) => learn.getBbsThreads(course, {bqid:'',kind:'yb',start:0,length:30,...options}));
  add('learn.reply','learn:write', ([course,thread,content],ctx) => learn.postBbsReply(course,thread,content,undefined,undefined,ctx.beforeWrite));
  add('learn.post','learn:write', ([course,bqid,title,html],ctx) => learn.postBbsThread(course,{bqid,title,html},ctx.beforeWrite));
  add('coursex.semesters','info:read', () => getCourseXSemesters(runtime.fetch), false);
  add('coursex.search','info:read', ([query,semester]) => searchCourseXPublic(runtime.fetch,query,semester), false);
  add('coursex.detail','info:read', ([id]) => getCourseXDetailPublic(runtime.fetch,id), false);
  bind('library', info, {list:'getLibraryList',sections:'getLibrarySectionList',seats:'getLibrarySeatList',records:'getLibBookRecords'}, 'library:read');
  add('library.floors','library:read', ([id,date = 0]) => info.getLibraryFloorList({id,zhName:'',zhNameTrace:'',valid:true},date));
  add('library.book','library:book', ([seat,section,date = 0],ctx) => info.bookLibrarySeat(seat,section,date,session.username,ctx.beforeWrite));
  add('library.cancel','library:book', ([id],ctx) => info.cancelLibBooking(id,session.username,ctx.beforeWrite));
  const readOnly = {readOnlyInitialization:true};
  add('libroom.list','library:read', () => info.getLibRoomInfoList(session.username,readOnly));
  add('libroom.resources','library:read', ([date,kind]) => info.getLibRoomResourceList(session.username,date,kind,readOnly));
  add('libroom.records','library:read', () => info.getLibRoomRecords(session.username,readOnly));
  add('libroom.fuzzyMember','library:read', ([keyword]) => info.fuzzySearchLibRoomMember(session.username,keyword,readOnly));
  add('libroom.book','library:book', ([room,start,end,members = []],ctx) => info.bookLibRoom(session.username,room,start,end,members,ctx.beforeWrite));
  add('libroom.cancel','library:book', ([id],ctx) => info.cancelLibRoomBooking(session.username,id,ctx.beforeWrite));
  add('kongjian.page','dorm:read', async ([options = {}]) => { const {fields:_fields,formAction:_action,...page} = await info.kongjianPage(options); return page; });
  add('kongjian.my','dorm:read', () => info.kongjianMy());
  add('kongjian.book','kongjian:book', ([url,details],ctx) => info.kongjianBook(url,details,ctx.beforeWrite));
  add('kongjian.cancel','kongjian:book', ([id],ctx) => info.kongjianCancel(id,ctx.beforeWrite));
  const venue = new VenueClient({fetch:runtime.fetch});
  let venueEpoch = -1;
  async function ensureVenue() {
    if (venueEpoch === runtime.epoch()) return;
    venue.setToken(null);
    const epoch = runtime.epoch();
    const cas = await venue.casAddress('https://www.sports.tsinghua.edu.cn/venue/index.html');
    const response = await runtime.http.request(cas, {redirect:'follow'});
    const page = `${response.headers.get('x-onethu-final-url') ?? ''}\n${await response.text()}`;
    runtime.assertCurrent(epoch);
    const ticket = /[?&]uniToken=([^&\s"'<>]+)/.exec(page)?.[1];
    if (!ticket) throw new Error('VENUE_AUTH_REQUIRED');
    const token = await venue.exchangeUniToken(decodeURIComponent(ticket));
    runtime.assertCurrent(epoch); venue.setToken(token); venueEpoch = epoch;
  }
  const withVenue = (fn:ServiceOperation['run']) => async (args:any[],ctx:OperationContext) => {await ensureVenue();return fn(args,ctx);};
  add('venue.scenes','venue:read', withVenue(() => venue.sceneList()));
  add('venue.currentPage','venue:read', withVenue(([params]) => venue.currentPage(params)));
  add('venue.myRecords','venue:read', withVenue(([page = 1]) => venue.myRecords(page,10)));
  add('venue.cancel','venue:book', withVenue(([id],ctx) => venue.cancelReserve(id,ctx.beforeWrite)));
  // The official venue booking flow remains a browser link, matching the app.
  add('venue.jump','venue:read', ([id]) => ({url:`https://www.sports.tsinghua.edu.cn/venue/index.html#/reserveList?uuid=${encodeURIComponent(id)}`}),false);
  bind('gitlab', helper, {
    projects:'getGitRecentProjects',starred:'getGitStarredProjects',search:'searchGitProjects',project:'getGitProjectDetail',branches:'getGitProjectBranches',tree:'getGitProjectTree',file:'getGitProjectFileBlob',
    issue:'getGitProjectIssue',issueNotes:'getGitIssueNotes',mergeRequest:'getGitProjectMergeRequest',mergeRequestNotes:'getGitMergeRequestNotes',jobs:'getGitPipelineJobs',jobTrace:'getGitJobTrace',
    discussions:'getGitDiscussions',awards:'getGitAwards',requestCounts:'getGitRequestCounts',mergeRequestChanges:'getGitMergeRequestChanges',
  },'gitlab:read');
  add('gitlab.issues','gitlab:read', ([id,opts = {}]) => helper.getGitProjectIssues(id,opts.state,opts.search,opts.page));
  add('gitlab.mergeRequests','gitlab:read', ([id,opts = {}]) => helper.getGitProjectMergeRequests(id,opts.state,opts.search,opts.page));
  add('gitlab.pipelines','gitlab:read', ([id,opts = {}]) => helper.getGitProjectPipelines(id,opts.ref,opts.page));
  add('gitlab.createIssue','gitlab:write', ([id,title,description],ctx) => helper.createGitProjectIssue(id,title,description,ctx.beforeWrite));
  add('gitlab.setState','gitlab:write', ([kind,id,iid,state],ctx) => kind === 'issue' ? helper.setGitIssueState(id,iid,state,ctx.beforeWrite) : helper.setGitMergeRequestState(id,iid,state,ctx.beforeWrite));
  add('gitlab.comment','gitlab:write', ([kind,id,iid,body],ctx) => kind === 'issue' ? helper.addGitIssueNote(id,iid,body,ctx.beforeWrite) : helper.addGitMergeRequestNote(id,iid,body,ctx.beforeWrite));
  add('gitlab.updateComment','gitlab:write', ([kind,id,iid,note,body],ctx) => kind === 'issue' ? helper.updateGitIssueNote(id,iid,note,body,ctx.beforeWrite) : helper.updateGitMergeRequestNote(id,iid,note,body,ctx.beforeWrite));
  add('gitlab.createMergeRequest','gitlab:write', ([id,source,target,title,description],ctx) => helper.createGitMergeRequest(id,source,target,title,description,ctx.beforeWrite));
  add('gitlab.mergeMergeRequest','gitlab:write', ([id,iid],ctx) => helper.mergeGitMergeRequest(id,iid,ctx.beforeWrite));
  add('gitlab.react','gitlab:write', ([kind,id,iid,name,note],ctx) => helper.addGitAward(kind,id,iid,name,note,ctx.beforeWrite));
  add('gitlab.unreact','gitlab:write', ([kind,id,iid,award,note],ctx) => helper.removeGitAward(kind,id,iid,award,note,ctx.beforeWrite));
  add('gitlab.reply','gitlab:write', ([kind,id,iid,discussion,body],ctx) => helper.addGitDiscussionNote(kind,id,iid,discussion,body,ctx.beforeWrite));
  add('gitlab.deleteComment','gitlab:write', ([kind,id,iid,discussion,note],ctx) => helper.deleteGitDiscussionNote(kind,id,iid,discussion,note,ctx.beforeWrite));
  add('gitlab.resolveDiscussion','gitlab:write', ([kind,id,iid,discussion,resolved],ctx) => helper.resolveGitDiscussion(kind,id,iid,discussion,resolved,ctx.beforeWrite));
  add('gitlab.assignees','gitlab:write', ([kind,id,iid,users],ctx) => helper.assignGitTo(kind,id,iid,users,ctx.beforeWrite));

  /* 清小搭（xiaoda.tsinghua.edu.cn）：与桌面端共用 @onethu/core XiaodaClient，token 仅驻留守护进程内存并按 (epoch, username) 隔离 */
  let xdClient: XiaodaClient | null = null;
  let xdEpoch = -1;
  let xdUser = '';
  let xdInflight: Promise<XiaodaClient> | null = null;
  const XIAODA_HOSTS = new Set(['id.tsinghua.edu.cn', 'www.xiaoda.tsinghua.edu.cn', 'xiaoda.tsinghua.edu.cn', 'webvpn.tsinghua.edu.cn']);
  const xiaodaFetch = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !XIAODA_HOSTS.has(u.hostname)) {
      throw Object.assign(new Error(`HOST_BLOCKED:${u.hostname}`), { code: 'XIAODA_URL_REJECTED' });
    }
    if (typeof init.body === 'string' && /(?:^|&)i_pass=/.test(init.body) && u.hostname !== 'id.tsinghua.edu.cn' && u.hostname !== 'webvpn.tsinghua.edu.cn') {
      throw Object.assign(new Error('CREDENTIAL_TARGET_REJECTED'), { code: 'XIAODA_CREDENTIAL_TARGET_REJECTED' });
    }
    return runtime.fetch(url, init);
  };
  const xiaodaDirectFetch = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !XIAODA_HOSTS.has(u.hostname)) {
      throw Object.assign(new Error(`HOST_BLOCKED:${u.hostname}`), { code: 'XIAODA_URL_REJECTED' });
    }
    return runtime.fetchCampusDirect(url, init);
  };
  async function ensureXiaoda(force = false): Promise<XiaodaClient> {
    const epoch = runtime.epoch();
    const user = session.username;
    if (!force && xdClient && xdEpoch === epoch && xdUser === user && xdClient.hasToken()) {
      const exp = xdClient.tokenExpiresAt();
      if (exp === null || exp > Date.now() + 60_000) return xdClient;
    }
    if (xdInflight) return xdInflight;
    xdInflight = (async () => {
      const cred = typeof session.getIdCredentials === 'function' ? session.getIdCredentials() : null;
      let lastErr: unknown = null;
      for (const fn of [xiaodaDirectFetch, xiaodaFetch]) {
        try {
          const c = new XiaodaClient({ fetch: fn });
          await c.login(cred?.username, cred?.password, session.fingerprint, session.finger3);
          runtime.assertCurrent(epoch);
          if (session.username !== user) throw Object.assign(new Error('AUTH_SESSION_CHANGED'), { code: 'AUTH_SESSION_CHANGED' });
          xdClient = c;
          xdEpoch = epoch;
          xdUser = user;
          return c;
        } catch (e) {
          lastErr = e;
        }
      }
      const rawMsg = lastErr instanceof Error ? lastErr.message.replace(/ticket=[^&\s"']+/gi, 'ticket=***').slice(0, 140) : 'LOGIN_FAILED';
      throw Object.assign(new Error(rawMsg), { code: 'XIAODA_AUTH_REQUIRED' });
    })().finally(() => {
      xdInflight = null;
    });
    return xdInflight;
  }
  async function withXiaoda<T>(fn: (c: XiaodaClient) => Promise<T>): Promise<T> {
    const c = await ensureXiaoda(false);
    try {
      return await fn(c);
    } catch (e) {
      if (e instanceof XiaodaAuthRequiredError) {
        xdClient = null;
        return fn(await ensureXiaoda(true));
      }
      throw e;
    }
  }
  add('xiaoda.status', 'xiaoda:read', async () => {
    const u = await withXiaoda((c) => c.getUserInfo());
    return { available: true, name: u.name, department: u.department };
  });
  add('xiaoda.balance', 'xiaoda:read', () => withXiaoda((c) => c.dadouBalance()));
  add('xiaoda.models', 'xiaoda:read', () => withXiaoda((c) => c.customModels()));
  add('xiaoda.agents', 'xiaoda:read', async () => {
    const groups = await withXiaoda((c) => c.builtinGroups());
    return groups.flatMap((g) => (g.members ?? []).map((m) => ({ ...m, group: g.name })));
  });
  add('xiaoda.conversations', 'xiaoda:read', ([page = 1]) => withXiaoda((c) => c.conversationPage(Number(page) || 1, 15)));
  add('xiaoda.conversation', 'xiaoda:read', ([id]) => withXiaoda((c) => c.conversationMessages(String(id))));
  add('xiaoda.skills', 'xiaoda:read', ([query = '', page = 1]) =>
    withXiaoda((c) => (String(query).trim() ? c.skillSearch(String(query).trim(), Number(page) || 1, 15) : c.skillList(Number(page) || 1, 15))),
  );
  add('xiaoda.skill', 'xiaoda:read', ([id]) => withXiaoda((c) => c.skillDetail(String(id))));
  add('xiaoda.ask', 'xiaoda:chat', async ([agentId, question], ctx) => {
    await ctx.beforeWrite();
    return withXiaoda(async (c) => {
      const convId = await c.createConversation();
      return c.chatNative({ agentId: String(agentId), query: String(question), convId, onDelta: () => {} });
    });
  });
  return operations;
}
