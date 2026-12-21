import type { NextPage } from 'next';
import React, { useState } from 'react';

import { PageContainer } from '@/components/common/PageContainer';
import { EventCaptureReview } from '@/components/event/EventCaptureReview';
import { EventSetupForm } from '@/components/event/EventSetupForm';
import { LiveBoothRunner } from '@/components/event/LiveBoothRunner';
import { MyEventsList } from '@/components/event/MyEventsList';
import { EventCaptureRecord, EventConfig } from '@/utils/eventDb';

type EventViewMode = 'list' | 'setup' | 'booth' | 'review';

const EventPage: NextPage = () => {
  const [viewMode, setViewMode] = useState<EventViewMode>('list');
  const [selectedEvent, setSelectedEvent] = useState<EventConfig | undefined>();
  const [reviewTargetCapture, setReviewTargetCapture] = useState<EventCaptureRecord | undefined>();
  const [initialSpotlightCapture, setInitialSpotlightCapture] = useState<
    EventCaptureRecord | undefined
  >();

  const handleCreateNew = () => {
    setSelectedEvent(undefined);
    setViewMode('setup');
  };

  const handleEditEvent = (event: EventConfig) => {
    setSelectedEvent(event);
    setViewMode('setup');
  };

  const handleSavedEvent = (saved: EventConfig) => {
    setSelectedEvent(saved);
    setViewMode('list');
  };

  const handleLaunchBooth = (event: EventConfig) => {
    setSelectedEvent(event);
    setReviewTargetCapture(undefined);
    setInitialSpotlightCapture(undefined);
    setViewMode('booth');
  };

  const handleReviewCaptures = (event: EventConfig, capture?: EventCaptureRecord) => {
    setSelectedEvent(event);
    setReviewTargetCapture(capture);
    setInitialSpotlightCapture(undefined);
    setViewMode('review');
  };

  const pageSubtitle =
    viewMode !== 'list' && selectedEvent?.name
      ? `🎉 Event — ${selectedEvent.name}`
      : '🎉 Event';

  return (
    <PageContainer favicon="🎉" title="Event Booth" subtitle={pageSubtitle} compactLayout>
      {viewMode === 'list' && (
        <MyEventsList
          onCreateNew={handleCreateNew}
          onEditEvent={handleEditEvent}
          onLaunchBooth={handleLaunchBooth}
          onReviewCaptures={(evt) => handleReviewCaptures(evt)}
        />
      )}

      {viewMode === 'setup' && (
        <EventSetupForm
          initialEvent={selectedEvent}
          onSaved={handleSavedEvent}
          onCancel={() => setViewMode('list')}
        />
      )}

      {viewMode === 'booth' && selectedEvent && (
        <LiveBoothRunner
          event={selectedEvent}
          initialSpotlightCapture={initialSpotlightCapture}
          onSpotlightConsumed={() => setInitialSpotlightCapture(undefined)}
          onExit={() => setViewMode('list')}
          onEditCapture={(cap) => handleReviewCaptures(selectedEvent, cap)}
        />
      )}

      {viewMode === 'review' && selectedEvent && (
        <EventCaptureReview
          event={selectedEvent}
          initialCapture={reviewTargetCapture}
          onBack={() => {
            setInitialSpotlightCapture(undefined);
            setViewMode('booth');
          }}
          onFinalized={(cap) => {
            setInitialSpotlightCapture(cap);
            setViewMode('booth');
          }}
        />
      )}
    </PageContainer>
  );
};

export default EventPage;