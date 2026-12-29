package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/turn/v5"
	"github.com/pion/webrtc/v4"
)

// Keep the fixture on this machine, even with multiple network adapters or no LAN.
func loopbackAPI() *webrtc.API {
	var set webrtc.SettingEngine
	set.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	set.SetIncludeLoopbackCandidate(true)
	set.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	set.SetIPFilter(net.IP.IsLoopback)
	set.SetRemoteIPFilter(net.IP.IsLoopback)
	return webrtc.NewAPI(webrtc.WithSettingEngine(set))
}

func localHub(site *url.URL) *hub {
	h := newHub(site)
	h.api = loopbackAPI()
	return h
}

// The site and one player behind it: answers every view and sends a numbered packet every 10 ms.
type site struct {
	*httptest.Server
	mu                                  sync.Mutex
	offers, renews, ended, plis, refuse int
	small                               []bool
	slow                                time.Duration
	auth, origins, agents               map[string]bool
	sdp, grid                           string
	cams                                []*webrtc.PeerConnection
}

func newSite(t *testing.T) *site {
	s := &site{grid: `{"feeds":[],"ice":[]}`, auth: map[string]bool{}, origins: map[string]bool{}, agents: map[string]bool{}}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		switch {
		case r.URL.Path == "/api/grid":
			fmt.Fprint(w, s.grid)
		case r.Method == "DELETE":
			s.ended++
			w.WriteHeader(204)
		case strings.HasPrefix(r.URL.Path, "/api/direct/"):
			s.auth[r.Header.Get("Authorization")], s.origins[r.Header.Get("Origin")], s.agents[r.UserAgent()] = true, true, true
			if s.refuse != 0 {
				w.WriteHeader(s.refuse)
				return
			}
			body, _ := io.ReadAll(r.Body)
			s.sdp, s.small = string(body), append(s.small, r.URL.Query().Get("small") == "1")
			if r.Method == "PATCH" {
				s.renews++
				fmt.Fprint(w, answer(t, s.cams[len(s.cams)-1], s.sdp))
				return
			}
			s.offers++
			time.Sleep(s.slow)
			w.Header().Set("Location", fmt.Sprintf("%s/view-%d", r.URL.Path, s.offers))
			w.WriteHeader(201)
			fmt.Fprint(w, answer(t, s.camera(t), s.sdp))
		default:
			fmt.Fprintf(w, "%s %s", r.Host, r.URL.Path)
		}
	}))
	t.Cleanup(func() {
		s.Close()
		for _, c := range s.cams {
			c.Close()
		}
	})
	return s
}

func (s *site) camera(t *testing.T) *webrtc.PeerConnection {
	pc, err := loopbackAPI().NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	track, _ := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "v", "cam")
	sender, err := pc.AddTrack(track)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			ps, _, err := sender.ReadRTCP()
			if err != nil {
				return
			}
			for _, p := range ps {
				if _, ok := p.(*rtcp.PictureLossIndication); ok {
					s.mu.Lock()
					s.plis++
					s.mu.Unlock()
				}
			}
		}
	}()
	go func() {
		for n := uint16(0); pc.ConnectionState() != webrtc.PeerConnectionStateClosed; n++ {
			track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: n, Timestamp: uint32(n) * 900}, Payload: []byte{0x10, 0, 0, 0}})
			time.Sleep(10 * time.Millisecond)
		}
	}()
	s.cams = append(s.cams, pc)
	return pc
}

func answer(t *testing.T, pc *webrtc.PeerConnection, offer string) string {
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}); err != nil {
		t.Error(err)
		return ""
	}
	a, err := pc.CreateAnswer(nil)
	if err != nil {
		t.Error(err)
		return ""
	}
	done := webrtc.GatheringCompletePromise(pc)
	pc.SetLocalDescription(a)
	<-done
	return pc.LocalDescription().SDP
}

func (s *site) seen(what func() bool) func() bool {
	return func() bool { s.mu.Lock(); defer s.mu.Unlock(); return what() }
}

func until(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(8 * time.Second); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never: " + what)
		}
	}
}

func run(t *testing.T, s *site) *httptest.Server {
	u, _ := url.Parse(s.URL)
	h := localHub(u)
	h.linger = 200 * time.Millisecond
	l := httptest.NewServer(h)
	t.Cleanup(l.Close)
	return l
}

// A page on this computer that watches.
type page struct {
	pc      *webrtc.PeerConnection
	at      string
	status  int
	mu      sync.Mutex
	packets int
}

func (p *page) got() int { p.mu.Lock(); defer p.mu.Unlock(); return p.packets }

func send(t *testing.T, method, url, token, body string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Origin", url[:strings.Index(url, "/api")])
	req.Header.Set("User-Agent", "Mozilla/5.0 (a browser)")
	req.Header.Set("Content-Type", "application/sdp")
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func watch(t *testing.T, base, token, query string) *page {
	return watchStream(t, base, token, "abcdefghijkl", query)
}

func watchStream(t *testing.T, base, token, stream, query string) *page {
	t.Helper()
	p := &page{}
	p.pc, _ = loopbackAPI().NewPeerConnection(webrtc.Configuration{})
	t.Cleanup(func() { p.pc.Close() })
	p.pc.OnTrack(func(tr *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			if _, _, err := tr.ReadRTP(); err != nil {
				return
			}
			p.mu.Lock()
			p.packets++
			p.mu.Unlock()
		}
	})
	for _, k := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
		p.pc.AddTransceiverFromKind(k, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
	}
	o, _ := p.pc.CreateOffer(nil)
	done := webrtc.GatheringCompletePromise(p.pc)
	p.pc.SetLocalDescription(o)
	<-done
	r := send(t, "POST", base+"/api/direct/"+stream+query, token, p.pc.LocalDescription().SDP)
	defer r.Body.Close()
	p.status, p.at = r.StatusCode, r.Header.Get("Location")
	if r.StatusCode == 201 {
		b, _ := io.ReadAll(r.Body)
		if err := p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: string(b)}); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

func TestOneViewForEverybodyHere(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	var pages [3]*page
	var all sync.WaitGroup
	for i := range pages {
		all.Go(func() { pages[i] = watch(t, l.URL, "one", "") })
	}
	all.Wait()
	for i, p := range pages {
		if p.status != 201 || !regexp.MustCompile(`^/api/direct/abcdefghijkl/[\w-]+$`).MatchString(p.at) {
			t.Fatal(i, p.status, p.at)
		}
		until(t, "a picture for each", func() bool { return p.got() > 50 })
	}
	s.mu.Lock()
	if s.offers != 1 || !s.auth["Bearer one"] || !s.origins[s.URL] || !s.agents["Mozilla/5.0 (a browser)"] || len(s.origins) != 1 {
		t.Error(s.offers, s.auth, s.origins, s.agents)
	}
	plis := s.plis
	s.mu.Unlock()
	// A page that comes later can only begin at a full picture, so it asks the player for one.
	late := watch(t, l.URL, "one", "")
	until(t, "a full picture for the one who comes later", s.seen(func() bool { return s.plis > plis }))
	until(t, "a picture for them", func() bool { return late.got() > 20 })

	for _, p := range append(pages[:], late) {
		if s.seen(func() bool { return s.ended > 0 })() {
			t.Fatal("ended while someone still watched")
		}
		if r := send(t, "DELETE", l.URL+p.at, "one", ""); r.StatusCode != 204 {
			t.Error("leaving:", r.StatusCode)
		}
	}
	until(t, "the player stops sending after the last one", s.seen(func() bool { return s.ended == 1 }))
}

// What the site lets through, from control/src/sdp.ts.
func TestTheSiteAcceptsTheOffer(t *testing.T) {
	s := newSite(t)
	watch(t, run(t, s).URL, "one", "")
	lines := strings.Split(strings.TrimSuffix(s.sdp, "\r\n"), "\r\n")
	var media []string
	for _, x := range lines {
		if !regexp.MustCompile(`^[a-z]=`).MatchString(x) || regexp.MustCompile(`(?i)^a=(simulcast|rid|crypto|ssrc-group:SIM)\b|x-google-`).MatchString(x) {
			t.Error("refused:", x)
		}
		if strings.HasPrefix(x, "a=fingerprint:") && !strings.HasPrefix(x, "a=fingerprint:sha-256 ") {
			t.Error(x)
		}
		if strings.HasPrefix(x, "m=") {
			media = append(media, strings.Fields(x)[0]+" "+strings.Fields(x)[2])
		}
	}
	if fmt.Sprint(media) != "[m=video UDP/TLS/RTP/SAVPF m=audio UDP/TLS/RTP/SAVPF]" {
		t.Error(media)
	}
}

func TestAccessIsNeverShared(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	mine := watch(t, l.URL, "one", "")
	until(t, "a picture", func() bool { return mine.got() > 5 })
	s.mu.Lock()
	s.refuse = 403
	s.mu.Unlock()
	if p := watch(t, l.URL, "two", ""); p.status != 403 {
		t.Error("another access rides along:", p.status)
	}
	if r := send(t, "DELETE", l.URL+mine.at, "two", ""); r.StatusCode != 404 {
		t.Error("another access ended the view:", r.StatusCode)
	}
	// What the site says goes to the page, which knows what to do about it.
	s.mu.Lock()
	s.refuse = 503
	s.mu.Unlock()
	if p := watch(t, l.URL, "three", ""); p.status != 503 {
		t.Error(p.status)
	}
}

func TestSmallOnlyWhileThatWillDoForAll(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	grid := watch(t, l.URL, "one", "?small=1")
	until(t, "a picture", func() bool { return grid.got() > 5 })
	obs := watch(t, l.URL, "one", "")
	until(t, "the full picture", s.seen(func() bool { return fmt.Sprint(s.small) == "[true false]" && s.renews == 1 }))
	send(t, "DELETE", l.URL+obs.at, "one", "")
	until(t, "small again", s.seen(func() bool { return fmt.Sprint(s.small) == "[true false true]" }))
	n := grid.got()
	until(t, "the picture goes on", func() bool { return grid.got() > n+20 })
}

func TestTheEndOfTheCameraEndsEveryView(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	p := watch(t, l.URL, "one", "")
	until(t, "a picture", func() bool { return p.got() > 5 })
	s.cams[0].Close()
	until(t, "the page notices", func() bool {
		st := p.pc.ConnectionState()
		return st == webrtc.PeerConnectionStateClosed || st == webrtc.PeerConnectionStateDisconnected || st == webrtc.PeerConnectionStateFailed
	})
	if q := watch(t, l.URL, "one", ""); q.status != 201 {
		t.Error(q.status)
	}
	if s.offers != 2 {
		t.Error("a new view of the camera:", s.offers)
	}
}

// The player may take seconds to answer, and the page may have gone by then.
func TestAViewNobodyWaitsForIsGivenBack(t *testing.T) {
	s := newSite(t)
	s.slow = 600 * time.Millisecond
	l := run(t, s)
	ctx, stop := context.WithTimeout(t.Context(), 150*time.Millisecond)
	defer stop()
	req, _ := http.NewRequestWithContext(ctx, "POST", l.URL+"/api/direct/abcdefghijkl", strings.NewReader("v=0"))
	if _, err := http.DefaultClient.Do(req); err == nil {
		t.Fatal("answered too soon")
	}
	until(t, "given back", s.seen(func() bool { return s.offers == 1 && s.ended == 1 }))
}

func TestTheRestIsTheSite(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	r, err := http.Get(l.URL + "/pd/")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r.Body)
	if string(b) != strings.TrimPrefix(s.URL, "http://")+" /pd/" {
		t.Error(string(b))
	}
	// Another site can point its own name at this computer. It gets nothing.
	req, _ := http.NewRequest("GET", l.URL+"/pd/", nil)
	req.Host = "evil.example"
	if r, _ := http.DefaultClient.Do(req); r.StatusCode != 403 {
		t.Error(r.StatusCode)
	}
}

func TestUpstreamPolicy(t *testing.T) {
	conf, err := upstreamPolicy(`{"directOnly":true,"ice":[{"urls":["stun:example.test"]}]}`)
	if err != nil || len(conf.ICEServers) != 1 || conf.ICETransportPolicy != webrtc.ICETransportPolicyAll {
		t.Fatal("direct policy")
	}
	for _, body := range []string{
		`{"directOnly":true,"ice":[{"urls":["stun:example.test","turn:example.test"]}]}`,
		`{"directOnly":true,"ice":[{"urls":"turns:example.test"}]}`,
	} {
		if _, err := upstreamPolicy(body); err == nil {
			t.Error("accepted relay in direct-only mode")
		}
	}
	conf, err = upstreamPolicy(`{"ice":[{"urls":"turn:example.test"}]}`)
	if err != nil || conf.ICETransportPolicy != webrtc.ICETransportPolicyRelay {
		t.Fatal("privacy requires relay")
	}
	s := newSite(t)
	r, err := http.Get(run(t, s).URL + "/api/grid")
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	if r.Header.Get("X-ISEC-Hub") != "1" {
		t.Error("downstream must not mistake the local hop for a direct path")
	}
}

func TestRejectInvalidGridPolicy(t *testing.T) {
	for _, body := range []string{
		`{}`, `{"ice":null}`, `{"ice":[{}]}`, `{"ice":[{"urls":[]}]}`,
		`{"ice":[{"urls":"turn:"}]}`, `{"ice":[{"urls":"http:example.test"}]}`,
		`{"ice":[{"urls":["stun:example.test",false]}]}`,
	} {
		if _, err := upstreamPolicy(body); err == nil {
			t.Errorf("invalid policy accepted: %s", body)
		}
	}
	auto, err := upstreamPolicy(`{"ice":[{"urls":"stun:example.test"},{"urls":["turn:example.test","turns:example.test"],"username":"test","credential":"temporary"}]}`)
	if err != nil || auto.ICETransportPolicy != webrtc.ICETransportPolicyAll || len(auto.ICEServers) != 2 || auto.ICEServers[1].Credential != "temporary" {
		t.Error("auto needs both direct and authenticated relay candidates")
	}
}

func TestLocalHopDoesNotUseRelay(t *testing.T) {
	s := newSite(t)
	l := run(t, s)
	for _, req := range []struct{ method, path, body string }{
		{"POST", "?route=relay", "v=0"},
		{"PATCH", "/view?route=tcp", "v=0"},
		{"POST", "", "v=0\r\na=candidate:1 1 udp 1 192.0.2.1 9000 typ relay\r\n"},
		{"PATCH", "/view", "v=0\r\na=remote-candidates:1 192.0.2.1 9000\r\n"},
	} {
		r := send(t, req.method, l.URL+"/api/direct/abcdefghijkl"+req.path, "one", req.body)
		r.Body.Close()
		if r.StatusCode != http.StatusUnprocessableEntity {
			t.Errorf("%s %s: got %d", req.method, req.path, r.StatusCode)
		}
	}
	if s.seen(func() bool { return s.offers != 0 || s.renews != 0 })() {
		t.Error("rejected local requests reached the player")
	}
}

func TestDirectOnlyReturnsRejectedPlayerView(t *testing.T) {
	// A stale answering player can still send a relay candidate. Give its slot back immediately.
	ended := make(chan string, 1)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "GET":
			fmt.Fprint(w, `{"directOnly":true,"ice":[]}`)
		case "POST":
			w.Header().Set("Location", r.URL.Path+"/stale")
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, "v=0\r\na=candidate:1 1 udp 1 192.0.2.1 9000 typ relay\r\n")
		case "DELETE":
			ended <- r.URL.Path
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	l := httptest.NewServer(localHub(u))
	defer l.Close()
	p := watch(t, l.URL, "one", "")
	if p.status != http.StatusUnprocessableEntity {
		t.Fatalf("relay from player: got %d", p.status)
	}
	select {
	case path := <-ended:
		if path != "/api/direct/abcdefghijkl/stale" {
			t.Error("released wrong view")
		}
	default:
		t.Error("player still sending")
	}
}

func loopbackTURN(t *testing.T) string {
	// The local viewer still connects directly. Only the player's upstream
	// connection must use a relay. The UDP socket never answers a request.
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	addr := listener.Addr().String()
	silent, err := net.ListenPacket("udp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { silent.Close() })
	const realm = "loopback.test"
	key := turn.GenerateAuthKey("fixture", realm, "temporary")
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(a *turn.RequestAttributes) (string, []byte, bool) {
			return a.Username, key, a.Username == "fixture"
		},
		ListenerConfigs: []turn.ListenerConfig{{
			Listener:          listener,
			PermissionHandler: func(_ net.Addr, ip net.IP) bool { return ip.IsLoopback() },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{
				RelayAddress: net.IPv4(127, 0, 0, 1), Address: "127.0.0.1",
			},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { server.Close() })
	return fmt.Sprintf(`{"ice":[{"urls":["turn:%s?transport=udp","turn:%s?transport=tcp"],"username":"fixture","credential":"temporary"}]}`, addr, addr)
}

func TestTenCameraLineup(t *testing.T) {
	for _, route := range []string{"direct", "turn-tcp"} {
		t.Run(route, func(t *testing.T) {
			s := newSite(t)
			if route == "turn-tcp" {
				s.grid = loopbackTURN(t)
			}
			l := run(t, s)
			// Distinct PD credentials need independent upstream feeds.
			var pages []*page
			for _, token := range []string{"first", "second"} {
				started := time.Now()
				var next [10]*page
				var all sync.WaitGroup
				for i := range next {
					all.Go(func() { next[i] = watchStream(t, l.URL, token, fmt.Sprintf("camera%06d", i), "") })
				}
				all.Wait()
				pages = append(pages, next[:]...)
				before := make([]int, len(pages))
				for i, p := range pages {
					if p == nil || p.status != http.StatusCreated {
						t.Fatal("camera unavailable")
					}
					before[i] = p.got()
				}
				until(t, "fresh video on every feed", func() bool {
					for i, p := range pages {
						if p.got() < before[i]+50 {
							return false
						}
					}
					return true
				})
				if !s.seen(func() bool { return s.offers == len(pages) && relayed.MatchString(s.sdp) == (route == "turn-tcp") })() {
					t.Fatal("wrong upstream count or route")
				}
				t.Logf("%d active feeds with fresh packets after %v", len(pages), time.Since(started))
			}
			for i, p := range pages {
				token := "first"
				if i >= 10 {
					token = "second"
				}
				send(t, "DELETE", l.URL+p.at, token, "").Body.Close()
			}
			until(t, "release of both lineups", s.seen(func() bool { return s.ended == len(pages) }))
		})
	}
}
