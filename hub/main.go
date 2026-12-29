// Prototype: receives each camera once and shares it with every page and OBS source on this computer.
// It serves the site on localhost and answers for the site only when a page asks to watch, so the pages need no change.
package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

const (
	maxSDP     = 32 << 10
	gatherTime = 3 * time.Second
	pliGap     = 500 * time.Millisecond // a full picture is large, so don't ask for one more often
)

var relayed = regexp.MustCompile(`(?im)\btyp\s+relay\b|^a=remote-candidate`)
var direct = regexp.MustCompile(`^/api/direct/([a-z0-9]{12})(?:/([\w-]{1,64}))?$`)

type hub struct {
	site   *url.URL
	proxy  *httputil.ReverseProxy
	client *http.Client
	api    *webrtc.API
	linger time.Duration // how long a camera stays after the last page has left, for one that reloads

	mu    sync.Mutex
	feeds map[string]*feed
}

// A feed is one camera from the player. It belongs to one PD access, so that nobody watches with somebody else's.
type feed struct {
	hub                       *hub
	key, token, stream, agent string
	pc                        *webrtc.PeerConnection
	at                        string        // the view's address at the site
	renewing                  sync.Mutex    // one change of size at a time
	ready                     chan struct{} // closed once status is known
	status                    int
	strict                    bool

	// Under hub.mu:
	tracks       []*webrtc.TrackLocalStaticRTP
	views        map[string]*view
	small        bool
	over, asking bool
	ssrc         webrtc.SSRC
	asked        time.Time
	leaving      *time.Timer
}

// A view is one page here that watches.
type view struct {
	pc    *webrtc.PeerConnection
	small bool
}

func newHub(site *url.URL) *hub {
	media, found, set := &webrtc.MediaEngine{}, &interceptor.Registry{}, webrtc.SettingEngine{}
	if err := errors.Join(media.RegisterDefaultCodecs(), webrtc.RegisterDefaultInterceptors(media, found)); err != nil {
		log.Fatal(err)
	}
	set.SetICETimeouts(3*time.Second, 6*time.Second, time.Second)
	set.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	origin := site.Scheme + "://" + site.Host
	return &hub{
		site: site, client: &http.Client{Timeout: 25 * time.Second}, linger: 3 * time.Second, feeds: map[string]*feed{},
		api: webrtc.NewAPI(webrtc.WithMediaEngine(media), webrtc.WithInterceptorRegistry(found), webrtc.WithSettingEngine(set)),
		proxy: &httputil.ReverseProxy{
			Rewrite: func(r *httputil.ProxyRequest) {
				r.SetURL(site)
				r.Out.Host = site.Host
				if r.In.Header.Get("Origin") != "" {
					r.Out.Header.Set("Origin", origin)
				}
				r.Out.Header.Del("Referer")
				r.Out.Header.Del("Cookie") // for watching only: nobody signs in through here
			},
			ModifyResponse: func(r *http.Response) error {
				r.Header.Del("Set-Cookie")
				if r.Request.URL.Path == "/api/grid" {
					r.Header.Set("X-ISEC-Hub", "1") // local ICE is not the player's route
				}
				return nil
			},
		},
	}
}

func (h *hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := r.Host
	if host, _, err := net.SplitHostPort(name); err == nil {
		name = host
	}
	// Any website can point its own name at this computer.
	if name != "localhost" && name != "127.0.0.1" {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	m := direct.FindStringSubmatch(r.URL.Path)
	if m == nil {
		h.proxy.ServeHTTP(w, r)
		return
	}
	token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	query := r.URL.Query()
	small := query.Get("small") == "1"
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxSDP))
	switch {
	case err != nil:
		w.WriteHeader(http.StatusRequestEntityTooLarge)
	case r.Method != "DELETE" && (relayed.Match(body) || query.Get("route") == "relay" || query.Get("route") == "tcp"):
		// The browser and the hub are on this PC, even if the player needs a relay.
		w.WriteHeader(http.StatusUnprocessableEntity)
	case r.Method == "POST" && m[2] == "":
		h.join(w, r, m[1], token, string(body), small)
	case r.Method == "PATCH" && m[2] != "":
		h.again(w, m[1], m[2], token, string(body), small)
	case r.Method == "DELETE" && m[2] != "":
		if f, v := h.find(m[1], m[2], token); v != nil {
			f.leave(m[2])
			w.WriteHeader(http.StatusNoContent)
		} else {
			w.WriteHeader(http.StatusNotFound)
		}
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (h *hub) find(stream, id, token string) (*feed, *view) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if f := h.feeds[token+"/"+stream]; f != nil {
		return f, f.views[id]
	}
	return nil, nil
}

// join lets one more page watch, and asks the player if it is the first.
func (h *hub) join(w http.ResponseWriter, r *http.Request, stream, token, offer string, small bool) {
	id, key := rand.Text(), token+"/"+stream
	h.mu.Lock()
	f := h.feeds[key]
	if f == nil {
		f = &feed{hub: h, key: key, token: token, stream: stream, agent: r.UserAgent(), small: small, ready: make(chan struct{}), views: map[string]*view{}}
		h.feeds[key] = f
		go f.open()
	}
	if f.leaving != nil {
		f.leaving.Stop()
	}
	v := &view{small: small}
	f.views[id] = v
	h.mu.Unlock()

	select {
	case <-f.ready:
	case <-r.Context().Done():
		f.leave(id)
		return
	}
	if f.status != http.StatusCreated {
		f.leave(id)
		w.WriteHeader(f.status)
		return
	}
	pc, err := h.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		f.leave(id)
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		switch s {
		case webrtc.PeerConnectionStateConnected:
			f.askPicture()
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateClosed:
			f.leave(id)
		}
	})
	h.mu.Lock()
	over := f.over
	if !over {
		v.pc = pc
	}
	tracks := f.tracks
	h.mu.Unlock()
	if over {
		pc.Close()
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	for _, t := range tracks {
		sender, err := pc.AddTrack(t)
		if err != nil {
			log.Print(err)
			continue
		}
		go func() { // must be read for lost packets to be sent again
			for {
				ps, _, err := sender.ReadRTCP()
				if err != nil {
					return
				}
				for _, p := range ps {
					switch p.(type) {
					case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
						f.askPicture()
					}
				}
			}
		}()
	}
	sdp, err := answerTo(pc, offer)
	if err != nil {
		f.leave(id)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	f.resize()
	w.Header().Set("Location", "/api/direct/"+stream+"/"+id)
	reply(w, http.StatusCreated, sdp)
}

// again agrees on a page's view once more: on another size, or after its connection was lost.
func (h *hub) again(w http.ResponseWriter, stream, id, token, offer string, small bool) {
	f, v := h.find(stream, id, token)
	if v == nil || v.pc == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	sdp, err := answerTo(v.pc, offer)
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	h.mu.Lock()
	v.small = small
	h.mu.Unlock()
	f.resize()
	reply(w, http.StatusOK, sdp)
}

func reply(w http.ResponseWriter, status int, sdp string) {
	w.Header().Set("Content-Type", "application/sdp")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	io.WriteString(w, sdp)
}

func answerTo(pc *webrtc.PeerConnection, offer string) (string, error) {
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}); err != nil {
		return "", err
	}
	a, err := pc.CreateAnswer(nil)
	if err != nil {
		return "", err
	}
	return describe(pc, a)
}

// describe applies a description and gives it with the addresses found.
func describe(pc *webrtc.PeerConnection, d webrtc.SessionDescription) (string, error) {
	done := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(d); err != nil {
		return "", err
	}
	select {
	case <-done:
	case <-time.After(gatherTime):
	}
	return pc.LocalDescription().SDP, nil
}

// ask sends the site a description and gives its answer.
func (f *feed) ask(method, path string, small bool, sdp string) (status int, answer, at string) {
	u := f.hub.site.JoinPath(path)
	if small {
		u.RawQuery = "small=1"
	}
	req, err := http.NewRequest(method, u.String(), strings.NewReader(sdp))
	if err != nil {
		return http.StatusBadGateway, "", ""
	}
	req.Header.Set("Authorization", "Bearer "+f.token)
	req.Header.Set("Content-Type", "application/sdp")
	req.Header.Set("Origin", f.hub.site.Scheme+"://"+f.hub.site.Host)
	req.Header.Set("User-Agent", f.agent)
	r, err := f.hub.client.Do(req)
	if err != nil {
		return http.StatusBadGateway, "", ""
	}
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return http.StatusBadGateway, "", ""
	}
	return r.StatusCode, string(b), r.Header.Get("Location")
}

// open connects to the player. Whoever waits for the feed gets what the site said.
func (f *feed) open() {
	f.status = f.connect()
	f.hub.mu.Lock()
	over := f.over
	f.hub.mu.Unlock()
	if over { // everybody left while the player was answering
		f.close()
	} else if f.status != http.StatusCreated {
		f.end()
	}
	close(f.ready)
}

func upstreamPolicy(body string) (webrtc.Configuration, error) {
	var grid struct {
		DirectOnly bool
		Ice        []struct {
			URLs                 any
			Username, Credential string
		}
	}
	if json.Unmarshal([]byte(body), &grid) != nil || grid.Ice == nil {
		return webrtc.Configuration{}, errors.New("invalid grid")
	}
	conf := webrtc.Configuration{ICETransportPolicy: webrtc.ICETransportPolicyAll}
	stun, turn := false, false
	for _, s := range grid.Ice {
		x := webrtc.ICEServer{Username: s.Username, Credential: s.Credential}
		switch u := s.URLs.(type) {
		case string:
			x.URLs = []string{u}
		case []any:
			for _, one := range u {
				url, ok := one.(string)
				if !ok {
					return webrtc.Configuration{}, errors.New("invalid ICE URL")
				}
				x.URLs = append(x.URLs, url)
			}
		}
		if len(x.URLs) == 0 {
			return webrtc.Configuration{}, errors.New("missing ICE URL")
		}
		for _, raw := range x.URLs {
			scheme, address, _ := strings.Cut(strings.ToLower(raw), ":")
			if address == "" {
				return webrtc.Configuration{}, errors.New("missing ICE address")
			}
			switch scheme {
			case "stun", "stuns":
				stun = true
			case "turn", "turns":
				turn = true
			default:
				return webrtc.Configuration{}, errors.New("unknown ICE server")
			}
		}
		conf.ICEServers = append(conf.ICEServers, x)
	}
	if grid.DirectOnly && turn {
		return webrtc.Configuration{}, errors.New("relay forbidden")
	}
	if turn && !stun {
		conf.ICETransportPolicy = webrtc.ICETransportPolicyRelay
	}
	return conf, nil
}

func (f *feed) connect() int {
	h := f.hub
	status, body, _ := f.ask("GET", "/api/grid", false, "")
	if status != http.StatusOK {
		return status
	}
	conf, err := upstreamPolicy(body)
	if err != nil {
		return http.StatusBadGateway
	}
	f.strict = true
	for _, server := range conf.ICEServers {
		for _, raw := range server.URLs {
			if strings.HasPrefix(strings.ToLower(raw), "turn") {
				f.strict = false
			}
		}
	}
	pc, err := h.api.NewPeerConnection(conf)
	if err != nil {
		log.Print(err)
		return http.StatusInternalServerError
	}
	h.mu.Lock()
	f.pc = pc
	h.mu.Unlock()
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed || s == webrtc.PeerConnectionStateClosed {
			f.end()
		}
	})
	pc.OnTrack(func(t *webrtc.TrackRemote, _ *webrtc.RTPReceiver) { f.share(t) })
	kinds := []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio}
	for _, k := range kinds {
		if _, err := pc.AddTransceiverFromKind(k, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			return http.StatusInternalServerError
		}
	}
	o, err := pc.CreateOffer(nil)
	if err != nil {
		return http.StatusInternalServerError
	}
	offer, err := describe(pc, o)
	if err != nil {
		return http.StatusInternalServerError
	}
	status, answer, at := f.ask("POST", "/api/direct/"+f.stream, f.small, offer)
	if status != http.StatusCreated {
		return status
	}
	h.mu.Lock()
	f.at = at
	h.mu.Unlock()
	if f.strict && relayed.MatchString(answer) {
		return http.StatusUnprocessableEntity
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer}); err != nil {
		log.Print(err)
		return http.StatusBadGateway
	}
	// What the player will send, known before the first packet so that the pages needn't wait for it.
	parts := strings.Split(answer, "\nm=")[1:]
	var tracks []*webrtc.TrackLocalStaticRTP
	for i, t := range pc.GetTransceivers() {
		codecs := t.Receiver().GetParameters().Codecs
		if i >= len(parts) || len(codecs) == 0 || strings.Contains(parts[i], "a=inactive") || strings.Contains(parts[i], "a=recvonly") {
			continue // no mic
		}
		track, err := webrtc.NewTrackLocalStaticRTP(codecs[0].RTPCodecCapability, kinds[i].String(), f.stream)
		if err != nil {
			return http.StatusInternalServerError
		}
		tracks = append(tracks, track)
	}
	h.mu.Lock()
	f.tracks = tracks
	h.mu.Unlock()
	return http.StatusCreated
}

// share passes the packets on as they come, with their own times and numbers.
func (f *feed) share(in *webrtc.TrackRemote) {
	<-f.ready
	f.hub.mu.Lock()
	var out *webrtc.TrackLocalStaticRTP
	for _, t := range f.tracks {
		if t.Kind() == in.Kind() {
			out = t
		}
	}
	if in.Kind() == webrtc.RTPCodecTypeVideo {
		f.ssrc = in.SSRC()
	}
	f.hub.mu.Unlock()
	if out == nil {
		return
	}
	if !strings.EqualFold(in.Codec().MimeType, out.Codec().MimeType) {
		log.Printf("%s sends %s, not %s as agreed", f.stream, in.Codec().MimeType, out.Codec().MimeType)
		f.end()
		return
	}
	f.askPicture()
	for {
		p, _, err := in.ReadRTP()
		if err != nil {
			return
		}
		p.Extension, p.Extensions = false, nil // their numbers mean something else to each page
		if err := out.WriteRTP(p); err != nil && !errors.Is(err, io.ErrClosedPipe) {
			log.Print(err)
		}
	}
}

// askPicture asks the player for a full picture, the only place where a page can begin.
func (f *feed) askPicture() {
	h := f.hub
	h.mu.Lock()
	defer h.mu.Unlock()
	if f.ssrc == 0 || f.over || f.asking {
		return
	}
	f.asking = true
	time.AfterFunc(max(0, pliGap-time.Since(f.asked)), func() {
		h.mu.Lock()
		f.asking, f.asked = false, time.Now()
		ssrc := f.ssrc
		h.mu.Unlock()
		f.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: uint32(ssrc)}})
	})
}

// resize asks the player for the small picture while that will do for every page.
func (f *feed) resize() {
	h := f.hub
	h.mu.Lock()
	want := len(f.views) > 0
	for _, v := range f.views {
		want = want && v.small
	}
	if f.over || want == f.small || len(f.views) == 0 {
		h.mu.Unlock()
		return
	}
	was := f.small
	f.small = want
	h.mu.Unlock()
	go func() {
		if !f.renew(want) {
			h.mu.Lock()
			f.small = was // the next page to come or go tries again
			h.mu.Unlock()
		}
	}()
}

func (f *feed) renew(small bool) bool {
	f.renewing.Lock()
	defer f.renewing.Unlock()
	f.hub.mu.Lock()
	at := f.at
	f.hub.mu.Unlock()
	o, err := f.pc.CreateOffer(nil)
	if err != nil {
		return false
	}
	offer, err := describe(f.pc, o)
	if err != nil {
		return false
	}
	status, answer, _ := f.ask("PATCH", at, small, offer)
	if status == http.StatusOK && (!f.strict || !relayed.MatchString(answer)) && f.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer}) == nil {
		return true
	}
	f.pc.SetLocalDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeRollback})
	return false
}

func (f *feed) leave(id string) {
	h := f.hub
	h.mu.Lock()
	v := f.views[id]
	delete(f.views, id)
	if v != nil && len(f.views) == 0 && !f.over {
		f.leaving = time.AfterFunc(h.linger, func() {
			h.mu.Lock()
			empty := len(f.views) == 0
			h.mu.Unlock()
			if empty {
				f.end()
			}
		})
	}
	h.mu.Unlock()
	if v != nil {
		if v.pc != nil {
			v.pc.Close()
		}
		f.resize()
	}
}

// end closes the camera and every page's view of it. The pages then ask again by themselves.
func (f *feed) end() {
	h := f.hub
	h.mu.Lock()
	if f.over {
		h.mu.Unlock()
		return
	}
	f.over = true
	if h.feeds[f.key] == f {
		delete(h.feeds, f.key)
	}
	views := f.views
	f.views = map[string]*view{}
	h.mu.Unlock()
	for _, v := range views {
		if v.pc != nil {
			v.pc.Close()
		}
	}
	f.close()
}

// close hangs up on the player and gives the place back.
func (f *feed) close() {
	f.hub.mu.Lock()
	pc, at := f.pc, f.at
	f.at = ""
	f.hub.mu.Unlock()
	if pc != nil {
		pc.Close()
	}
	if at != "" {
		f.ask("DELETE", at, false, "")
	}
}

func main() {
	site := flag.String("site", "https://cam.isec.net.cn", "address of the camera site")
	port := flag.String("port", "8787", "port on this computer")
	flag.Parse()
	u, err := url.Parse(*site)
	if err != nil || u.Host == "" {
		log.Fatal("-site must be an address such as https://cam.isec.net.cn")
	}
	log.Printf("In your links, write http://localhost:%s instead of %s", *port, *site)
	log.Fatal(http.ListenAndServe("127.0.0.1:"+*port, newHub(u)))
}
