import { Asset } from "expo-asset";
import { useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import type { PanelLayout } from "./detector";

type Result = PanelLayout | null;
let request: ((jpeg: string) => Promise<Result>) | undefined;

export function scanModel(jpeg: string) {
  return request?.(jpeg) ?? Promise.resolve(null);
}

// One local inference session per reader. Only the latest waiting page matters.
export function PanelEngine() {
  const view = useRef<WebView<object>>(null);
  const [source, setSource] = useState<{uri:string}>();
  const receive = useRef<(data:string)=>void>(()=>{});
  const reset = useRef<()=>void>(()=>{});

  useLayoutEffect(() => {
    type Job = {id:number; jpeg:string; finish:(layout:Result)=>void};
    let next = 0, generation = 0;
    let loading = false, ready = false;
    let active: Job | undefined, waiting: Job | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      generation++;
      clearTimeout(timer);
      loading = ready = false;
      active?.finish(null);
      waiting?.finish(null);
      active = waiting = undefined;
    };
    const fail = () => {
      stop();
      setSource(undefined);
      console.warn("Guided model unavailable. Using local gutter detection.");
    };
    reset.current = fail;
    function pump() {
      if (!waiting || active || loading) return;
      timer = setTimeout(fail, 30000);
      if (!ready) {
        loading = true;
        const version = generation;
        Asset.fromModule(require("../../assets/panels.html")).downloadAsync().then(asset => {
          if (version !== generation) return;
          if (!asset.localUri?.startsWith("file://")) return fail();
          setSource({uri:asset.localUri});
        }).catch(() => { if (version === generation) fail(); });
        return;
      }
      active = waiting;
      waiting = undefined;
      view.current?.injectJavaScript("window.scan("+active.id+","+JSON.stringify(active.jpeg)+");true;");
    }
    receive.current = data => {
      const msg = JSON.parse(data);
      if (msg.error) return fail();
      if (msg.ready && loading) {
        clearTimeout(timer);
        loading = false;
        ready = true;
      } else if (active && active.id === msg.id) {
        clearTimeout(timer);
        active.finish(msg.layout);
        active = undefined;
      }
      pump();
    };
    request = jpeg => new Promise<Result>(finish => {
      waiting?.finish(null);
      waiting = {id: ++next,jpeg,finish};
      pump();
    });
    return () => { request = undefined; stop(); };
  }, []);

  if (!source) return null;
  return <View pointerEvents="none" accessibilityElementsHidden style={{position:"absolute",width:1,height:1,opacity:0}}>
    <WebView<object> ref={view} source={source} originWhitelist={["file://*","about:blank"]}
      allowingReadAccessToURL={source.uri} allowFileAccess
      onShouldStartLoadWithRequest={r => r.url === source.uri || r.url === "about:blank"}
      onMessage={event => receive.current(event.nativeEvent.data)}
      onError={() => reset.current()} onContentProcessDidTerminate={() => reset.current()}
      javaScriptCanOpenWindowsAutomatically={false} />
  </View>;
}

