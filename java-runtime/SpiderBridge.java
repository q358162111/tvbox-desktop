import com.github.catvod.crawler.Spider;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class SpiderBridge {

    private static final Map<String, Spider> CACHE = new ConcurrentHashMap<String, Spider>();

    private static final Object OUT_LOCK = new Object();

    public static void main(String[] args) throws Exception {
        final BufferedReader in = new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        final PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, "UTF-8"), true);
        final ExecutorService pool = Executors.newFixedThreadPool(16);
        String line;
        while ((line = in.readLine()) != null) {
            if (line.trim().length() == 0) continue;
            final String requestLine = line;
            JSONObject probe;
            try { probe = new JSONObject(requestLine); } catch (Throwable e) { probe = new JSONObject(); }
            String cmd = probe.optString("cmd", "call");
            if ("shutdown".equals(cmd)) {
                JSONObject resp = new JSONObject();
                resp.put("id", probe.opt("id")).put("ok", true).put("data", "bye");
                synchronized (OUT_LOCK) { out.println(resp); out.flush(); }
                pool.shutdownNow();
                break;
            }
            if ("ping".equals(cmd)) {
                JSONObject resp = new JSONObject();
                resp.put("id", probe.opt("id")).put("ok", true).put("data", "pong");
                synchronized (OUT_LOCK) { out.println(resp); out.flush(); }
                continue;
            }
            pool.execute(new Runnable() {
                public void run() {
                    JSONObject resp = new JSONObject();
                    try {
                        JSONObject req = new JSONObject(requestLine);
                        resp.put("id", req.opt("id"));
                        handle(req, resp);
                    } catch (Throwable e) {
                        resp.put("ok", false).put("error", message(e));
                    }
                    synchronized (OUT_LOCK) { out.println(resp); out.flush(); }
                }
            });
        }
    }

    private static String message(Throwable e) {
        String s = e.getMessage();
        return s == null || s.length() == 0 ? e.getClass().getSimpleName() : s;
    }

    private static void handle(JSONObject req, JSONObject resp) throws Exception {
        String cls = req.optString("class");
        String ext = req.optString("ext", "");
        String method = req.optString("method");
        JSONArray args = req.optJSONArray("args");
        if (args == null) args = new JSONArray();
        if (cls.length() == 0) throw new Exception("缺少爬虫类名");
        if (!cls.matches("[A-Za-z0-9_]+")) throw new Exception("非法爬虫类名: " + cls);

        String key = cls + "|" + ext;
        Spider spider = CACHE.get(key);
        if (spider == null) {
            synchronized (CACHE) {
                spider = CACHE.get(key);
                if (spider == null) {
                    Class<?> c = Class.forName("com.github.catvod.spider." + cls);
                    spider = (Spider) c.getDeclaredConstructor().newInstance();
                    try {
                        spider.init(null, ext);
                    } catch (Throwable e) {
                        System.err.println("init failed: " + message(e));
                    }
                    CACHE.put(key, spider);
                }
            }
        }

        String result = invoke(spider, method, args);
        resp.put("ok", true).put("data", result == null ? "" : result);
    }

    private static HashMap<String, String> toMap(Object v) {
        HashMap<String, String> map = new HashMap<String, String>();
        if (v instanceof JSONObject) {
            JSONObject o = (JSONObject) v;
            java.util.Iterator<String> it = o.keys();
            while (it.hasNext()) {
                String k = it.next();
                map.put(k, String.valueOf(o.opt(k)));
            }
        }
        return map;
    }

    private static List<String> toList(Object v) {
        List<String> list = new ArrayList<String>();
        if (v instanceof JSONArray) {
            JSONArray a = (JSONArray) v;
            for (int i = 0; i < a.length(); i++) list.add(String.valueOf(a.opt(i)));
        } else if (v != null) {
            list.add(String.valueOf(v));
        }
        return list;
    }

    private static String invoke(Spider sp, String method, JSONArray a) throws Exception {
        if ("home".equals(method)) {
            return sp.homeContent(a.length() > 0 && a.optBoolean(0));
        }
        if ("homeVod".equals(method)) {
            return sp.homeVideoContent();
        }
        if ("category".equals(method)) {
            HashMap<String, String> ext = a.length() > 3 ? toMap(a.opt(3)) : new HashMap<String, String>();
            boolean filter = a.length() > 2 && a.optBoolean(2);
            try {
                return sp.categoryContent(a.optString(0), a.optString(1), filter, ext);
            } catch (Throwable e) {
                Method m = sp.getClass().getMethod("categoryContent", String.class, String.class, boolean.class, HashMap.class);
                return (String) m.invoke(sp, a.optString(0), a.optString(1), filter, ext);
            }
        }
        if ("search".equals(method)) {
            String key = a.optString(0);
            boolean quick = a.length() > 1 && a.optBoolean(1);
            if (a.length() > 2 && !a.isNull(2)) {
                try {
                    return sp.searchContent(key, quick, a.optString(2));
                } catch (Throwable e) {
                    // 旧版接口无分页参数
                }
            }
            return sp.searchContent(key, quick);
        }
        if ("detail".equals(method)) {
            return sp.detailContent(toList(a.opt(0)));
        }
        if ("play".equals(method)) {
            return sp.playerContent(a.optString(0), a.optString(1), toList(a.opt(2)));
        }
        if ("sniffer".equals(method)) {
            return sp.manualVideoCheck() ? "true" : "false";
        }
        throw new Exception("未知方法: " + method);
    }
}
