package rotation

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/azylman/mirrormere/internal/api"
	"github.com/azylman/mirrormere/internal/domain"
	"github.com/azylman/mirrormere/internal/events"
	"github.com/azylman/mirrormere/internal/layout"
)

type mockController struct {
	ctrlErr     error
	totalScreen int
	layout      ScreenLayoutSnapshot
	lastNodeID  string
}

func doReq(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	var r io.Reader
	if body != "<nil>" {
		r = strings.NewReader(body)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, r))
	return rec
}

func (m *mockController) SelectScreenForNode(nodeID string, index int) (events.ScreenRotateData, error) {
	m.lastNodeID = nodeID
	if m.ctrlErr != nil {
		return events.ScreenRotateData{}, m.ctrlErr
	}
	return events.ScreenRotateData{CurrentScreen: index, TotalScreens: m.totalScreen}, nil
}

func (m *mockController) AdvanceScreenForNode(nodeID, _ string) (events.ScreenRotateData, error) {
	m.lastNodeID = nodeID
	if m.ctrlErr != nil {
		return events.ScreenRotateData{}, m.ctrlErr
	}
	return events.ScreenRotateData{CurrentScreen: 1, TotalScreens: m.totalScreen}, nil
}

func (m *mockController) PauseRotationForNode(nodeID string, _ time.Duration) (int, error) {
	m.lastNodeID = nodeID
	return 0, m.ctrlErr
}

func (m *mockController) ResumeRotationForNode(nodeID string) (int, error) {
	m.lastNodeID = nodeID
	return 0, m.ctrlErr
}

func (m *mockController) ScreenLayoutForNode(nodeID string) ScreenLayoutSnapshot {
	m.lastNodeID = nodeID
	return m.layout
}

func runRotationEndpointCase(t *testing.T, handlerSelector func(*Handler) http.HandlerFunc, path string, tc rotationCase, totalScreens int) {
	t.Helper()
	var ctrl ScreenController
	if !tc.nilCtrl {
		ctrl = &mockController{totalScreen: totalScreens, ctrlErr: tc.ctrlErr}
	}
	h := NewHandler(ctrl)
	rec := doReq(handlerSelector(h), tc.method, path, tc.body)
	if rec.Code != tc.wantCode || (tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub)) {
		t.Fatalf("got (%d, %q), want (%d, sub %q)", rec.Code, rec.Body.String(), tc.wantCode, tc.wantSub)
	}
}

type rotationCase struct {
	name     string
	method   string
	body     string
	nilCtrl  bool
	ctrlErr  error
	wantCode int
	wantSub  string
}

func TestHandler_PostScreenSelect(t *testing.T) {
	t.Parallel()
	tests := []rotationCase{
		{"valid_index_2", http.MethodPost, `{"screen_index":2}`, false, nil, http.StatusOK, `"current_screen":2`},
		{"options_cors", http.MethodOptions, "", false, nil, http.StatusNoContent, ""},
		{"get_not_allowed", http.MethodGet, "", false, nil, http.StatusMethodNotAllowed, ""},
		{"nil_controller", http.MethodPost, `{"screen_index":1}`, true, nil, http.StatusInternalServerError, "not configured"},
		{"invalid_json", http.MethodPost, `{bad`, false, nil, http.StatusBadRequest, "invalid request body"},
		{"ctrl_err", http.MethodPost, `{"screen_index":9}`, false, ErrInvalidScreenIndex, http.StatusBadRequest, ErrInvalidScreenIndex.Error()},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			runRotationEndpointCase(t, func(h *Handler) http.HandlerFunc { return h.PostScreenSelect }, "/api/screen/select", tc, 3)
		})
	}
}

func TestHandler_PostScreenAdvance(t *testing.T) {
	t.Parallel()
	tests := []rotationCase{
		{"default_next", http.MethodPost, "", false, nil, http.StatusOK, `"current_screen":1`},
		{"nil_body", http.MethodPost, "<nil>", false, nil, http.StatusOK, `"current_screen":1`},
		{"explicit_prev", http.MethodPost, `{"direction":"prev"}`, false, nil, http.StatusOK, `"current_screen":1`},
		{"options_cors", http.MethodOptions, "", false, nil, http.StatusNoContent, ""},
		{"method_not_allowed", http.MethodPut, "", false, nil, http.StatusMethodNotAllowed, ""},
		{"nil_controller", http.MethodPost, "", true, nil, http.StatusInternalServerError, "not configured"},
		{"invalid_json", http.MethodPost, `{broken`, false, nil, http.StatusBadRequest, "invalid request body"},
		{"ctrl_err", http.MethodPost, `{"direction":"bad"}`, false, ErrInvalidDirection, http.StatusBadRequest, ErrInvalidDirection.Error()},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			runRotationEndpointCase(t, func(h *Handler) http.HandlerFunc { return h.PostScreenAdvance }, "/api/screen/advance", tc, 2)
		})
	}
}

func TestHandler_PostScreenPause(t *testing.T) {
	t.Parallel()
	tests := []rotationCase{
		{"pause_default", http.MethodPost, `{"paused":true}`, false, nil, http.StatusOK, `"paused":true`},
		{"pause_explicit", http.MethodPost, `{"paused":true,"duration_seconds":60}`, false, nil, http.StatusOK, `"paused":true`},
		{"resume", http.MethodPost, `{"paused":false}`, false, nil, http.StatusOK, `"paused":false`},
		{"options_cors", http.MethodOptions, "", false, nil, http.StatusNoContent, ""},
		{"method_not_allowed", http.MethodDelete, "", false, nil, http.StatusMethodNotAllowed, ""},
		{"nil_controller", http.MethodPost, `{"paused":true}`, true, nil, http.StatusInternalServerError, "not configured"},
		{"invalid_json", http.MethodPost, `{bad`, false, nil, http.StatusBadRequest, "invalid payload"},
		{"missing_paused", http.MethodPost, `{}`, false, nil, http.StatusBadRequest, "invalid payload"},
		{"missing_paused_dur", http.MethodPost, `{"duration_seconds":120}`, false, nil, http.StatusBadRequest, "invalid payload"},
		{"non_bool_paused", http.MethodPost, `{"paused":"true"}`, false, nil, http.StatusBadRequest, "invalid payload"},
		{"negative_dur", http.MethodPost, `{"paused":true,"duration_seconds":-5}`, false, nil, http.StatusBadRequest, "duration_seconds"},
		{"pause_err", http.MethodPost, `{"paused":true}`, false, errors.New("pause err"), http.StatusBadRequest, "pause err"},
		{"resume_err", http.MethodPost, `{"paused":false}`, false, errors.New("resume err"), http.StatusBadRequest, "resume err"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			runRotationEndpointCase(t, func(h *Handler) http.HandlerFunc { return h.PostScreenPause }, "/api/screen/pause", tc, 0)
		})
	}
}

func TestHandler_GetScreens(t *testing.T) {
	t.Parallel()
	layoutSnap := ScreenLayoutSnapshot{
		CurrentScreen:   1,
		IntervalSeconds: 60,
		Screens: []layout.Screen{
			{Index: 0, Widgets: []layout.PlacedWidget{{WidgetID: "clock", Type: "clock", Origin: [2]int{0, 0}, Dimensions: domain.Dimension{Cols: 2, Rows: 1}}}},
			{Index: 1, Widgets: []layout.PlacedWidget{{WidgetID: "weather", Origin: [2]int{2, 1}, Dimensions: domain.Dimension{Cols: 3, Rows: 2}}}},
		},
	}
	tests := []struct {
		name     string
		method   string
		ctrl     bool
		layout   ScreenLayoutSnapshot
		wantCode int
		wantSub  string
		wantResp *api.ScreensResponse
	}{
		{"get_layout", http.MethodGet, true, layoutSnap, http.StatusOK, "", &api.ScreensResponse{CurrentScreen: 1, IntervalSeconds: 60, Screens: []api.ScreenLayout{
			{Index: 0, Widgets: []api.WidgetPlacement{{WidgetID: "clock", Type: "clock", Origin: []int{0, 0}, Dimensions: []int{2, 1}}}},
			{Index: 1, Widgets: []api.WidgetPlacement{{WidgetID: "weather", Origin: []int{2, 1}, Dimensions: []int{3, 2}}}},
		}}},
		{"head_layout", http.MethodHead, true, layoutSnap, http.StatusOK, "", nil},
		{"empty_layout", http.MethodGet, true, ScreenLayoutSnapshot{IntervalSeconds: 30}, http.StatusOK, `"screens":[]`, nil},
		{"options", http.MethodOptions, true, layoutSnap, http.StatusNoContent, "", nil},
		{"post_not_allowed", http.MethodPost, true, layoutSnap, http.StatusMethodNotAllowed, "method not allowed", nil},
		{"nil_controller", http.MethodGet, false, layoutSnap, http.StatusInternalServerError, "not configured", nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var ctrl ScreenController
			if tc.ctrl {
				ctrl = &mockController{layout: tc.layout}
			}
			h := NewHandler(ctrl)
			rec := doReq(http.HandlerFunc(h.GetScreens), tc.method, "/api/screens", "<nil>")
			if rec.Code != tc.wantCode || (tc.wantSub != "" && !strings.Contains(rec.Body.String(), tc.wantSub)) {
				t.Fatalf("got (%d, %q), want (%d, sub %q)", rec.Code, rec.Body.String(), tc.wantCode, tc.wantSub)
			}
			if tc.wantResp == nil {
				return
			}
			var got api.ScreensResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if !reflect.DeepEqual(&got, tc.wantResp) {
				t.Fatalf("response = %+v, want %+v", got, *tc.wantResp)
			}
		})
	}
}

func TestHandler_NodeQueryRouting(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"get_screens", http.MethodGet, "/api/screens?node=apolosign", "<nil>"},
		{"select", http.MethodPost, "/api/screen/select?node=apolosign", `{"screen_index":1}`},
		{"advance", http.MethodPost, "/api/screen/advance?node=apolosign", `{"direction":"next"}`},
		{"pause", http.MethodPost, "/api/screen/pause?node=apolosign", `{"paused":true}`},
		{"resume", http.MethodPost, "/api/screen/pause?node=apolosign", `{"paused":false}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctrl := &mockController{totalScreen: 3, layout: ScreenLayoutSnapshot{IntervalSeconds: 30}}
			h := NewHandler(ctrl)
			var target http.HandlerFunc
			switch tc.name {
			case "get_screens":
				target = h.GetScreens
			case "select":
				target = h.PostScreenSelect
			case "advance":
				target = h.PostScreenAdvance
			default:
				target = h.PostScreenPause
			}
			rec := doReq(target, tc.method, tc.path, tc.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("got status %d, body %q", rec.Code, rec.Body.String())
			}
			if ctrl.lastNodeID != "apolosign" {
				t.Fatalf("lastNodeID = %q, want %q", ctrl.lastNodeID, "apolosign")
			}
		})
	}
}
