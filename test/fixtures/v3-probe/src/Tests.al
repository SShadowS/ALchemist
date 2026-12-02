codeunit 50301 "Probe Tests"
{
    Subtype = Test;

    [Test]
    procedure RunsLoop()
    var
        cu: Codeunit ProbeLib;
        a: Integer; b: Integer;
    begin
        a := 1; b := 2;
        if cu.DoLoop() <> 6 then Error('expected 6');
    end;

    [Test]
    procedure Fails()
    var
        cu: Codeunit ProbeLib;
    begin
        cu.Boom();
    end;

    [Test]
    [HandlerFunctions('Msg')]
    procedure Messages()
    var
        i: Integer;
    begin
        for i := 1 to 2 do
            Message('M%1', i);
    end;

    [MessageHandler]
    procedure Msg(Text: Text[1024])
    begin
    end;

    [Test]
    procedure UnhandledMessage()
    begin
        Message('nobody listens');
    end;
}
