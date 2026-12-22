package rotation

import "github.com/azylman/mirrormere/internal/events"

// Test-only accessors; production code reads state through snapshots and published events.
func (c *Coordinator) CurrentScreen() int {
	return c.CurrentScreenForNode("")
}

func (c *Coordinator) CurrentScreenForNode(nodeID string) int {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if st, ok := c.nodes[c.effectiveNodeKeyLocked(nodeID)]; ok {
		return st.currentScreen
	}
	return 0
}

func (c *Coordinator) ScreenRotateData() events.ScreenRotateData {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return buildRotateData(c.currentScreenLocked(""), c.nodeSnapshotLocked(""))
}

func (c *Coordinator) currentScreenLocked(nodeKey string) int {
	if st, ok := c.nodes[nodeKey]; ok {
		return st.currentScreen
	}
	return 0
}

func (c *Coordinator) defaultState() *nodeRotationState {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ensureNodeStateLocked("")
}
